using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Zalihe.Infrastructure.Persistence;

namespace Zalihe.IntegrationTests.Infrastructure;

public static class LostKeyRing
{
    /// <summary>
    /// Replaces the channel's stored keys and webhook secret with values encrypted by another key ring, as
    /// after moving the app to a server without the old Data Protection keys: they can't be decrypted.
    /// </summary>
    public static async Task MakeKeysUnreadableAsync(ZaliheApiFactory factory, Guid channelId)
    {
        var unreadable = new EphemeralDataProtectionProvider().CreateProtector("lost").Protect("old");
        using var scope = factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<AppDbContext>().SalesChannels.IgnoreQueryFilters()
            .Where(c => c.Id == channelId)
            .ExecuteUpdateAsync(s => s
                .SetProperty(c => c.EncryptedCredentials, unreadable)
                .SetProperty(c => c.EncryptedWebhookSecret, unreadable));
    }
}
