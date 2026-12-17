using System.Reflection;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Zalihe.Application.Common;
using Zalihe.Domain.Channels;
using Zalihe.Domain.Feedback;
using Zalihe.Domain.Items;
using Zalihe.Domain.Orders;
using Zalihe.Domain.Receipts;
using Zalihe.Domain.Stock;
using Zalihe.Domain.Tenants;
using Zalihe.Domain.Users;
using Zalihe.Infrastructure.Identity;

namespace Zalihe.Infrastructure.Persistence;

public class AppDbContext(DbContextOptions<AppDbContext> options, ITenantContext tenantContext, IDataChangeNotifier changeNotifier)
    : IdentityDbContext<User, IdentityRole<Guid>, Guid>(options), IAppDbContext
{
    /// <summary>
    /// Data shown on the company's screens (items, stock, orders, receipts). A saved change to any of them tells
    /// the company's open screens to reload (SPEC 11.1). Shop sync bookkeeping (mappings, channel status,
    /// webhook events) is left out, so a background push doesn't refresh every screen.
    /// </summary>
    private static readonly HashSet<Type> ScreenData =
    [
        typeof(Item), typeof(ItemImage), typeof(StockLevel), typeof(StockMovement),
        typeof(ExternalOrder), typeof(ExternalOrderLine), typeof(Receipt), typeof(ReceiptLine),
    ];

    /// <summary>Companies whose screen data was saved but not yet announced, because a transaction is open.</summary>
    private readonly HashSet<Guid> _changedTenants = [];

    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<Item> Items => Set<Item>();
    public DbSet<ItemChange> ItemChanges => Set<ItemChange>();
    public DbSet<ItemImage> ItemImages => Set<ItemImage>();
    public DbSet<StockMovement> StockMovements => Set<StockMovement>();
    public DbSet<StockLevel> StockLevels => Set<StockLevel>();
    public DbSet<SalesChannel> SalesChannels => Set<SalesChannel>();
    public DbSet<ShopAuthorization> ShopAuthorizations => Set<ShopAuthorization>();
    public DbSet<ItemChannelMapping> ItemChannelMappings => Set<ItemChannelMapping>();
    public DbSet<ExternalOrder> ExternalOrders => Set<ExternalOrder>();
    public DbSet<Receipt> Receipts => Set<Receipt>();
    public DbSet<WebhookEvent> WebhookEvents => Set<WebhookEvent>();
    public DbSet<LowStockAlert> LowStockAlerts => Set<LowStockAlert>();
    public DbSet<Invitation> Invitations => Set<Invitation>();
    public DbSet<PendingRegistration> PendingRegistrations => Set<PendingRegistration>();
    public DbSet<FeedbackMessage> FeedbackMessages => Set<FeedbackMessage>();
    public DbSet<FeedbackScreenshot> FeedbackScreenshots => Set<FeedbackScreenshot>();

    /// <summary>
    /// Read by the global query filters on every query. Throws when no tenant is set,
    /// so company data can never be read for "no company".
    /// </summary>
    private Guid CurrentTenantId => tenantContext.TenantId;

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        builder.Entity<Tenant>(tenant =>
        {
            tenant.Property(t => t.Name).HasMaxLength(Tenant.NameMaxLength);
        });

        builder.Entity<LowStockAlert>(alert =>
        {
            // One per company, so the company is the key.
            alert.HasKey(a => a.TenantId);
            alert.HasOne<Tenant>().WithOne().HasForeignKey<LowStockAlert>(a => a.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<Invitation>(invitation =>
        {
            invitation.Property(i => i.Email).HasMaxLength(Invitation.EmailMaxLength);
            invitation.Property(i => i.TokenHash).HasMaxLength(64);
            invitation.Property(i => i.Role).HasConversion<string>().HasMaxLength(16);
            invitation.HasIndex(i => i.TokenHash).IsUnique();
            // One invitation per address in a company: inviting again renews it.
            invitation.HasIndex(i => new { i.TenantId, i.Email }).IsUnique();
            invitation.HasOne<Tenant>().WithMany().HasForeignKey(i => i.TenantId).OnDelete(DeleteBehavior.Restrict);
            invitation.HasOne<User>().WithMany().HasForeignKey(i => i.InvitedByUserId).OnDelete(DeleteBehavior.Restrict);
        });

        // No TenantId: the company doesn't exist until the code is confirmed.
        builder.Entity<PendingRegistration>(pending =>
        {
            pending.Property(p => p.Email).HasMaxLength(Invitation.EmailMaxLength);
            pending.Property(p => p.CompanyName).HasMaxLength(Tenant.NameMaxLength);
            pending.Property(p => p.Name).HasMaxLength(User.NameMaxLength);
            pending.Property(p => p.Language).HasMaxLength(Languages.MaxLength);
            pending.Property(p => p.TokenHash).HasMaxLength(64);
            pending.Property(p => p.CodeHash).HasMaxLength(64);
            pending.HasIndex(p => p.Email).IsUnique();
            pending.HasIndex(p => p.TokenHash).IsUnique();
        });

        // Users are not company data in the filter sense: sign-in looks them up by email
        // before the company is known.
        builder.Entity<User>(user =>
        {
            user.Property(u => u.Name).HasMaxLength(User.NameMaxLength);
            user.Property(u => u.Language).HasMaxLength(Languages.MaxLength);
            user.Property(u => u.Role).HasConversion<string>().HasMaxLength(16);
            user.HasOne<Tenant>().WithMany().HasForeignKey(u => u.TenantId).OnDelete(DeleteBehavior.Restrict);
            user.HasIndex(u => u.TenantId);
        });

        builder.Entity<Item>(item =>
        {
            item.Property(i => i.Name).HasMaxLength(Item.NameMaxLength);
            item.Property(i => i.Sku).HasMaxLength(Item.SkuMaxLength);
            item.Property(i => i.Barcode).HasMaxLength(Item.BarcodeMaxLength);
            item.Property(i => i.Category).HasMaxLength(Item.CategoryMaxLength);
            item.Property(i => i.GroupName).HasMaxLength(Item.GroupNameMaxLength);
            item.Property(i => i.Unit)
                .HasMaxLength(8)
                .HasConversion(u => u.ToString().ToLowerInvariant(), s => Enum.Parse<Unit>(s, ignoreCase: true));
            item.Property(i => i.PurchasePrice).HasPrecision(18, 2);
            item.Property(i => i.SalePrice).HasPrecision(18, 2);
            item.Property(i => i.MinStock).HasPrecision(18, 3);
            item.HasOne<Tenant>().WithMany().HasForeignKey(i => i.TenantId).OnDelete(DeleteBehavior.Restrict);
            item.HasIndex(i => new { i.TenantId, i.Sku }).IsUnique();
            item.HasIndex(i => new { i.TenantId, i.Name });
        });

        builder.Entity<ItemChange>(change =>
        {
            change.Property(c => c.Kind).HasConversion<string>().HasMaxLength(16);
            // Changed fields are stored as one JSON document per entry.
            change.OwnsMany(c => c.Changes, field =>
            {
                field.ToJson();
                field.Property(f => f.Field).HasMaxLength(32);
            });
            change.HasOne<Item>().WithMany().HasForeignKey(c => c.ItemId).OnDelete(DeleteBehavior.Restrict);
            change.HasOne<Tenant>().WithMany().HasForeignKey(c => c.TenantId).OnDelete(DeleteBehavior.Restrict);
            change.HasOne<User>().WithMany().HasForeignKey(c => c.UserId).OnDelete(DeleteBehavior.Restrict);
            change.HasIndex(c => new { c.ItemId, c.OccurredAt });
        });

        builder.Entity<ItemImage>(image =>
        {
            // One picture per item, so the item is the key.
            image.HasKey(i => i.ItemId);
            image.Property(i => i.ContentType).HasMaxLength(16);
            image.HasOne<Item>().WithOne().HasForeignKey<ItemImage>(i => i.ItemId).OnDelete(DeleteBehavior.Restrict);
            image.HasOne<Tenant>().WithMany().HasForeignKey(i => i.TenantId).OnDelete(DeleteBehavior.Restrict);
            image.HasIndex(i => i.TenantId);
        });

        builder.Entity<StockMovement>(movement =>
        {
            movement.Property(m => m.Type).HasConversion<string>().HasMaxLength(16);
            movement.Property(m => m.Source).HasConversion<string>().HasMaxLength(16);
            movement.Property(m => m.Quantity).HasPrecision(18, 3);
            movement.Property(m => m.Note).HasMaxLength(StockMovement.NoteMaxLength);
            movement.Property(m => m.ExternalRef).HasMaxLength(StockMovement.ExternalRefMaxLength);
            movement.HasOne<Item>().WithMany().HasForeignKey(m => m.ItemId).OnDelete(DeleteBehavior.Restrict);
            movement.HasOne<Tenant>().WithMany().HasForeignKey(m => m.TenantId).OnDelete(DeleteBehavior.Restrict);
            movement.HasOne<User>().WithMany().HasForeignKey(m => m.UserId).OnDelete(DeleteBehavior.Restrict);
            // History per item (newest first) and "sold in the last 30 days".
            movement.HasIndex(m => new { m.ItemId, m.OccurredAt });
            movement.HasIndex(m => new { m.TenantId, m.Type, m.OccurredAt });
        });

        builder.Entity<StockLevel>(level =>
        {
            level.HasKey(l => l.ItemId);
            level.Property(l => l.Quantity).HasPrecision(18, 3);
            // Maps to PostgreSQL's xmin system column: a concurrent update fails instead of being lost.
            level.Property(l => l.RowVersion).IsRowVersion();
            level.HasOne<Item>().WithOne().HasForeignKey<StockLevel>(l => l.ItemId).OnDelete(DeleteBehavior.Restrict);
            level.HasOne<Tenant>().WithMany().HasForeignKey(l => l.TenantId).OnDelete(DeleteBehavior.Restrict);
            level.HasIndex(l => l.TenantId);
        });

        builder.Entity<SalesChannel>(channel =>
        {
            channel.Property(c => c.Type).HasConversion<string>().HasMaxLength(32);
            channel.Property(c => c.Status).HasConversion<string>().HasMaxLength(16);
            channel.Property(c => c.BaseUrl).HasMaxLength(SalesChannel.BaseUrlMaxLength);
            channel.Property(c => c.LastErrorCode).HasMaxLength(64);
            channel.HasOne<Tenant>().WithMany().HasForeignKey(c => c.TenantId).OnDelete(DeleteBehavior.Restrict);
            // One shop of each type per company in v1.
            channel.HasIndex(c => new { c.TenantId, c.Type }).IsUnique();
        });

        builder.Entity<ShopAuthorization>(authorization =>
        {
            authorization.Property(a => a.Type).HasConversion<string>().HasMaxLength(32);
            authorization.Property(a => a.BaseUrl).HasMaxLength(SalesChannel.BaseUrlMaxLength);
            authorization.Property(a => a.TokenHash).HasMaxLength(64);
            authorization.HasIndex(a => a.TokenHash).IsUnique();
            authorization.HasIndex(a => a.TenantId);
            authorization.HasOne<Tenant>().WithMany().HasForeignKey(a => a.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<ItemChannelMapping>(mapping =>
        {
            mapping.Property(m => m.ExternalId).HasMaxLength(ItemChannelMapping.ExternalIdMaxLength);
            mapping.Property(m => m.ParentExternalId).HasMaxLength(ItemChannelMapping.ExternalIdMaxLength);
            mapping.Property(m => m.ImageUrl).HasMaxLength(ItemChannelMapping.ImageUrlMaxLength);
            mapping.HasOne<Item>().WithMany().HasForeignKey(m => m.ItemId).OnDelete(DeleteBehavior.Restrict);
            mapping.HasOne<SalesChannel>().WithMany().HasForeignKey(m => m.ChannelId).OnDelete(DeleteBehavior.Restrict);
            mapping.HasOne<Tenant>().WithMany().HasForeignKey(m => m.TenantId).OnDelete(DeleteBehavior.Restrict);
            // A shop product belongs to one item, and an item to one product per shop.
            mapping.HasIndex(m => new { m.ChannelId, m.ExternalId }).IsUnique();
            mapping.HasIndex(m => new { m.ChannelId, m.ItemId }).IsUnique();
            mapping.HasIndex(m => m.TenantId);
        });

        builder.Entity<ExternalOrder>(order =>
        {
            order.Property(o => o.ExternalId).HasMaxLength(ExternalOrder.ExternalIdMaxLength);
            order.Property(o => o.Status).HasMaxLength(ExternalOrder.StatusMaxLength);
            order.Property(o => o.Source).HasConversion<string>().HasMaxLength(16);
            order.Property(o => o.Reference).HasMaxLength(ExternalOrder.ReferenceMaxLength);
            order.Property(o => o.Note).HasMaxLength(ExternalOrder.NoteMaxLength);
            order.HasMany(o => o.Lines).WithOne().HasForeignKey(l => l.ExternalOrderId).OnDelete(DeleteBehavior.Cascade);
            order.HasOne<SalesChannel>().WithMany().HasForeignKey(o => o.ChannelId).OnDelete(DeleteBehavior.Restrict);
            order.HasOne<Tenant>().WithMany().HasForeignKey(o => o.TenantId).OnDelete(DeleteBehavior.Restrict);
            // A shop sends many events for one order; they all update the same row.
            order.HasIndex(o => new { o.ChannelId, o.ExternalId }).IsUnique();
            // Manual orders have no shop, and NULLs never conflict, so their numbers need their own index.
            order.HasIndex(o => new { o.TenantId, o.ExternalId }).IsUnique().HasFilter("\"ChannelId\" IS NULL");
            order.HasIndex(o => o.TenantId);
            // The orders list shows the newest first.
            order.HasIndex(o => new { o.TenantId, o.PlacedAt });
        });

        builder.Entity<ExternalOrderLine>(line =>
        {
            line.ToTable("ExternalOrderLines");
            // The order creates its lines with their IDs, so a new line found on a loaded order is an insert, not an update.
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.ExternalProductId).HasMaxLength(ItemChannelMapping.ExternalIdMaxLength);
            line.Property(l => l.Name).HasMaxLength(ExternalOrderLine.NameMaxLength);
            line.Property(l => l.OrderedQuantity).HasPrecision(18, 3);
            line.Property(l => l.AppliedQuantity).HasPrecision(18, 3);
            line.HasOne<Item>().WithMany().HasForeignKey(l => l.ItemId).OnDelete(DeleteBehavior.Restrict);
            line.HasOne<Tenant>().WithMany().HasForeignKey(l => l.TenantId).OnDelete(DeleteBehavior.Restrict);
            line.HasIndex(l => new { l.ExternalOrderId, l.ExternalProductId }).IsUnique();
            line.HasIndex(l => l.TenantId);
        });

        builder.Entity<WebhookEvent>(webhookEvent =>
        {
            webhookEvent.Property(e => e.Topic).HasMaxLength(WebhookEvent.TopicMaxLength);
            webhookEvent.Property(e => e.Payload).HasColumnType("jsonb");
            webhookEvent.Property(e => e.Error).HasMaxLength(WebhookEvent.ErrorMaxLength);
            webhookEvent.HasOne<SalesChannel>().WithMany().HasForeignKey(e => e.ChannelId).OnDelete(DeleteBehavior.Restrict);
            webhookEvent.HasOne<Tenant>().WithMany().HasForeignKey(e => e.TenantId).OnDelete(DeleteBehavior.Restrict);
            // Old events are deleted by the time they were received (SPEC 8).
            webhookEvent.HasIndex(e => e.ReceivedAt);
            webhookEvent.HasIndex(e => e.TenantId);
        });

        builder.Entity<Receipt>(receipt =>
        {
            receipt.Property(r => r.SupplierName).HasMaxLength(Receipt.SupplierNameMaxLength);
            receipt.Property(r => r.DocumentNumber).HasMaxLength(Receipt.DocumentNumberMaxLength);
            receipt.Property(r => r.DocumentKey).HasMaxLength(Receipt.DocumentKeyMaxLength);
            receipt.Property(r => r.Status).HasConversion<string>().HasMaxLength(16);
            receipt.HasMany(r => r.Lines).WithOne().HasForeignKey(l => l.ReceiptId).OnDelete(DeleteBehavior.Cascade);
            receipt.HasOne<Tenant>().WithMany().HasForeignKey(r => r.TenantId).OnDelete(DeleteBehavior.Restrict);
            // The list shows the newest first; the same document entered twice is found by its key.
            receipt.HasIndex(r => new { r.TenantId, r.PostedAt });
            receipt.HasIndex(r => new { r.TenantId, r.DocumentKey });
        });

        builder.Entity<ReceiptLine>(line =>
        {
            line.ToTable("ReceiptLines");
            // The receipt creates its lines with their IDs, so they are inserts (as with order lines).
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.Quantity).HasPrecision(18, 3);
            line.Property(l => l.UnitPrice).HasPrecision(18, 2);
            line.HasOne<Item>().WithMany().HasForeignKey(l => l.ItemId).OnDelete(DeleteBehavior.Restrict);
            line.HasOne<Tenant>().WithMany().HasForeignKey(l => l.TenantId).OnDelete(DeleteBehavior.Restrict);
            line.HasIndex(l => l.TenantId);
            line.HasIndex(l => l.ItemId);
        });

        builder.Entity<FeedbackMessage>(feedback =>
        {
            feedback.Property(f => f.Kind).HasConversion<string>().HasMaxLength(16);
            feedback.Property(f => f.Prompt).HasConversion<string>().HasMaxLength(32);
            feedback.Property(f => f.Status).HasConversion<string>().HasMaxLength(16);
            feedback.Property(f => f.Message).HasMaxLength(FeedbackMessage.MessageMaxLength);
            feedback.Property(f => f.Page).HasMaxLength(FeedbackMessage.PageMaxLength);
            feedback.Property(f => f.Client).HasMaxLength(FeedbackMessage.ClientMaxLength);
            feedback.HasOne<Tenant>().WithMany().HasForeignKey(f => f.TenantId).OnDelete(DeleteBehavior.Restrict);
            feedback.HasOne<User>().WithMany().HasForeignKey(f => f.UserId).OnDelete(DeleteBehavior.Restrict);
            // The owner's list is newest first and filtered by status; the limit counts a user's last hour.
            feedback.HasIndex(f => new { f.Status, f.CreatedAt });
            feedback.HasIndex(f => new { f.UserId, f.CreatedAt });
            feedback.HasIndex(f => f.TenantId);
        });

        builder.Entity<FeedbackScreenshot>(screenshot =>
        {
            // One picture per message, so the message is the key.
            screenshot.HasKey(s => s.FeedbackId);
            screenshot.Property(s => s.ContentType).HasMaxLength(16);
            screenshot.HasOne<FeedbackMessage>().WithOne().HasForeignKey<FeedbackScreenshot>(s => s.FeedbackId).OnDelete(DeleteBehavior.Cascade);
            screenshot.HasOne<Tenant>().WithMany().HasForeignKey(s => s.TenantId).OnDelete(DeleteBehavior.Restrict);
            screenshot.HasIndex(s => s.TenantId);
        });

        ApplyTenantFilters(builder);
    }

    /// <summary>Adds "TenantId == current tenant" to every entity implementing <see cref="ITenantOwned"/>.</summary>
    private void ApplyTenantFilters(ModelBuilder builder)
    {
        var apply = typeof(AppDbContext).GetMethod(nameof(ApplyTenantFilter), BindingFlags.NonPublic | BindingFlags.Instance)!;
        foreach (var entityType in builder.Model.GetEntityTypes())
        {
            if (typeof(ITenantOwned).IsAssignableFrom(entityType.ClrType))
            {
                apply.MakeGenericMethod(entityType.ClrType).Invoke(this, [builder]);
            }
        }
    }

    private void ApplyTenantFilter<T>(ModelBuilder builder) where T : class, ITenantOwned =>
        builder.Entity<T>().HasQueryFilter(e => e.TenantId == CurrentTenantId);

    public Task<StockLevel?> LockStockLevelAsync(Guid itemId, CancellationToken ct) =>
        // FOR UPDATE makes other transactions wait for this row. xmin (the row version) is a system
        // column, so SELECT * leaves it out and it is listed explicitly. The tenant filter still applies,
        // because EF composes the global query filter around this SQL.
        StockLevels
            .FromSql($"""SELECT *, xmin FROM "StockLevels" WHERE "ItemId" = {itemId} FOR UPDATE""")
            .SingleOrDefaultAsync(ct);

    public async Task<ExternalOrder> LockOrAddExternalOrderAsync(ExternalOrder candidate, CancellationToken ct)
    {
        // Raw SQL skips the check in SaveChanges, so it is done here.
        if (candidate.TenantId != CurrentTenantId) throw new InvalidOperationException("The order belongs to a different tenant.");

        // When two events for a new order arrive together, the second insert waits for the first
        // transaction and then does nothing, instead of failing on the unique index.
        await Database.ExecuteSqlAsync($"""
            INSERT INTO "ExternalOrders" ("Id", "TenantId", "Source", "ChannelId", "ExternalId", "PlacedAt", "CreatedAt")
            VALUES ({candidate.Id}, {candidate.TenantId}, {candidate.Source.ToString()}, {candidate.ChannelId}, {candidate.ExternalId}, {candidate.PlacedAt}, {candidate.CreatedAt})
            ON CONFLICT ("ChannelId", "ExternalId") DO NOTHING
            """, ct);

        // Locks only the order row; its lines are changed only while the order is locked. The lines
        // must be read by a second statement: a statement that waited for the lock sees the latest
        // locked row, but reads every other table as it was when the statement started, so lines read
        // in the same statement could miss what the transaction holding the lock just applied.
        var id = await ExternalOrders
            .FromSql($"""SELECT * FROM "ExternalOrders" WHERE "ChannelId" = {candidate.ChannelId} AND "ExternalId" = {candidate.ExternalId} FOR UPDATE""")
            .Select(o => o.Id)
            .SingleAsync(ct);

        return await ExternalOrders.Include(o => o.Lines).SingleAsync(o => o.Id == id, ct);
    }

    public async Task<ExternalOrder?> LockExternalOrderAsync(Guid orderId, CancellationToken ct)
    {
        // The tenant filter applies around this SQL, so another company's order is never locked or found.
        // The lines are read by a second statement, after the lock (see LockOrAddExternalOrderAsync).
        var locked = await ExternalOrders
            .FromSql($"""SELECT * FROM "ExternalOrders" WHERE "Id" = {orderId} FOR UPDATE""")
            .Select(o => o.Id)
            .ToListAsync(ct);
        if (locked.Count == 0) return null;

        return await ExternalOrders.Include(o => o.Lines).SingleAsync(o => o.Id == orderId, ct);
    }

    public async Task<int> NextManualOrderNumberAsync(CancellationToken ct)
    {
        // UPDATE locks the company's row until the transaction ends, so a second order waits and gets
        // the next number; a rolled back order gives its number back.
        var numbers = await Database
            .SqlQuery<int>($"""
                UPDATE "Tenants" SET "LastManualOrderNumber" = "LastManualOrderNumber" + 1
                WHERE "Id" = {CurrentTenantId}
                RETURNING "LastManualOrderNumber" AS "Value"
                """)
            .ToListAsync(ct);
        return numbers.Single();
    }

    public Task<bool> EmployeesSeePurchasePricesAsync(CancellationToken ct) =>
        Tenants.Where(t => t.Id == CurrentTenantId).Select(t => t.EmployeesSeePurchasePrices).SingleAsync(ct);

    public Task<Guid?> FindChannelTenantAsync(Guid channelId, CancellationToken ct) =>
        SalesChannels
            .IgnoreQueryFilters()
            .Where(c => c.Id == channelId)
            .Select(c => (Guid?)c.TenantId)
            .SingleOrDefaultAsync(ct);

    public Task<Guid?> FindShopAuthorizationTenantAsync(string tokenHash, CancellationToken ct) =>
        ShopAuthorizations
            .IgnoreQueryFilters()
            .Where(a => a.TokenHash == tokenHash)
            .Select(a => (Guid?)a.TenantId)
            .SingleOrDefaultAsync(ct);

    public async Task<IReadOnlyList<ChannelOwner>> ListAllChannelsAsync(CancellationToken ct) =>
        await SalesChannels
            .IgnoreQueryFilters()
            .Where(c => c.Status != SalesChannelStatus.Disconnected)
            .OrderBy(c => c.Id)
            .Select(c => new ChannelOwner(c.TenantId, c.Id))
            .ToListAsync(ct);

    public async Task<IReadOnlyList<Guid>> ListAllTenantIdsAsync(CancellationToken ct) =>
        await Tenants.OrderBy(t => t.Id).Select(t => t.Id).ToListAsync(ct);

    public Task<int> DeleteWebhookEventsReceivedBeforeAsync(DateTimeOffset before, CancellationToken ct) =>
        WebhookEvents
            .IgnoreQueryFilters()
            .Where(e => e.ReceivedAt < before)
            .ExecuteDeleteAsync(ct);

    public override async Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken ct = default)
    {
        var changed = CheckChanges();
        var result = await base.SaveChangesAsync(acceptAllChangesOnSuccess, ct);
        _changedTenants.UnionWith(changed);
        if (Database.CurrentTransaction is null) await AnnounceChangesAsync();
        return result;
    }

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        var changed = CheckChanges();
        var result = base.SaveChanges(acceptAllChangesOnSuccess);
        _changedTenants.UnionWith(changed);
        // The notifier never throws, so nothing is lost by not waiting for it.
        if (Database.CurrentTransaction is null) _ = AnnounceChangesAsync();
        return result;
    }

    /// <summary>
    /// Tells the companies whose screen data changed since the last announcement. Called after a save outside a
    /// transaction and by <see cref="DataChangeTransactionInterceptor"/> after a commit, so a rolled back change
    /// is never announced.
    /// </summary>
    internal async Task AnnounceChangesAsync()
    {
        if (_changedTenants.Count == 0) return;
        Guid[] tenants = [.. _changedTenants];
        _changedTenants.Clear();
        await changeNotifier.DataChangedAsync(tenants);
    }

    /// <summary>Forgets changes of a transaction that was rolled back.</summary>
    internal void DiscardChanges() => _changedTenants.Clear();

    /// <summary>
    /// Last line of defence: a bug can't write one company's data into another company. Also returns the
    /// companies whose screen data is about to change.
    /// </summary>
    private HashSet<Guid> CheckChanges()
    {
        var changed = new HashSet<Guid>();
        foreach (var entry in ChangeTracker.Entries<ITenantOwned>())
        {
            if (entry.State == EntityState.Added && entry.Entity.TenantId != CurrentTenantId)
            {
                throw new InvalidOperationException(
                    $"{entry.Entity.GetType().Name} belongs to a different tenant than the current one.");
            }

            if (entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted
                && ScreenData.Contains(entry.Entity.GetType()))
            {
                changed.Add(entry.Entity.TenantId);
            }
        }

        return changed;
    }
}
