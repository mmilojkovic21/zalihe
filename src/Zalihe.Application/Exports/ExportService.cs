using Microsoft.EntityFrameworkCore;
using Zalihe.Application.Alerts;
using Zalihe.Application.Common;
using Zalihe.Domain.Items;
using Zalihe.Domain.Stock;

namespace Zalihe.Application.Exports;

public record ItemExportRow(
    string Sku,
    string Name,
    string? Barcode,
    Unit Unit,
    string? Category,
    string? GroupName,
    decimal? PurchasePrice,
    decimal? SalePrice,
    decimal MinStock,
    decimal Stock,
    bool IsActive);

public record MovementExportRow(
    DateTimeOffset OccurredAt,
    string Sku,
    string ItemName,
    Unit Unit,
    StockMovementType Type,
    decimal Quantity,
    StockMovementSource Source,
    string? ExternalRef,
    string? Note,
    string? UserName);

/// <summary>
/// The company's data for export files (admins and managers): every item with its stock, and the stock
/// movements of a period. Only reads; the file format is up to the caller.
/// </summary>
public class ExportService(IAppDbContext db, IUserDirectory users)
{
    /// <summary>All items, inactive ones too, with their current stock, by name.</summary>
    public async Task<IReadOnlyList<ItemExportRow>> ListItemsAsync(CancellationToken ct) =>
        await (from item in db.Items.AsNoTracking()
               join level in db.StockLevels on item.Id equals level.ItemId into levels
               from level in levels.DefaultIfEmpty()
               orderby item.Name, item.Sku
               select new ItemExportRow(item.Sku, item.Name, item.Barcode, item.Unit, item.Category, item.GroupName,
                   item.PurchasePrice, item.SalePrice, item.MinStock, level == null ? 0 : level.Quantity, item.IsActive))
            .ToListAsync(ct);

    /// <summary>
    /// Movements from the start of <paramref name="from"/> to the end of <paramref name="to"/>, both days
    /// in Serbian time, oldest first. An error when the period ends before it starts.
    /// </summary>
    public async Task<(IReadOnlyList<MovementExportRow>? Rows, AppError? Error)> ListMovementsAsync(
        DateOnly from, DateOnly to, CancellationToken ct)
    {
        if (to < from)
        {
            return (null, new AppError("export.range_invalid", "to"));
        }

        var start = StartOfDay(from);
        var end = StartOfDay(to.AddDays(1));
        var rows = await (from movement in db.StockMovements.AsNoTracking()
                          join item in db.Items on movement.ItemId equals item.Id
                          where movement.OccurredAt >= start && movement.OccurredAt < end
                          orderby movement.OccurredAt, movement.Id
                          select new
                          {
                              movement.OccurredAt, item.Sku, item.Name, item.Unit, movement.Type, movement.Quantity,
                              movement.Source, movement.ExternalRef, movement.Note, movement.UserId,
                          })
            .ToListAsync(ct);

        var userIds = rows.Where(r => r.UserId != null).Select(r => r.UserId!.Value).Distinct().ToList();
        var names = userIds.Count == 0 ? new Dictionary<Guid, string>() : await users.GetNamesAsync(userIds, ct);
        return (rows.Select(r => new MovementExportRow(r.OccurredAt, r.Sku, r.Name, r.Unit, r.Type, r.Quantity, r.Source,
                r.ExternalRef, r.Note, r.UserId is { } id && names.TryGetValue(id, out var name) ? name : null))
            .ToList(), null);
    }

    /// <summary>Midnight of the day in Serbian time, as a UTC instant.</summary>
    private static DateTimeOffset StartOfDay(DateOnly day)
    {
        var local = day.ToDateTime(TimeOnly.MinValue);
        return new DateTimeOffset(local, LowStockAlertService.Zone.GetUtcOffset(local)).ToUniversalTime();
    }
}
