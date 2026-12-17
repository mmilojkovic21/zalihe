using System.Text.Json;
using Zalihe.Application.Common;
using Zalihe.Domain.Channels;

namespace Zalihe.Application.Channels;

public static class SalesChannelFactoryExtensions
{
    /// <summary>A client for a saved shop, with its credentials decrypted only for this call.</summary>
    public static ISalesChannel Create(this ISalesChannelFactory factory, SalesChannel channel, ICredentialProtector protector)
    {
        // Callers check first; a disconnected shop has no keys and must not be contacted.
        var encrypted = channel.EncryptedCredentials
            ?? throw new InvalidOperationException($"Sales channel {channel.Id} is disconnected.");
        var credentials = JsonSerializer.Deserialize<WooCommerceCredentials>(protector.Unprotect(encrypted))!;
        return factory.Create(channel.Type, channel.BaseUrl, credentials);
    }
}
