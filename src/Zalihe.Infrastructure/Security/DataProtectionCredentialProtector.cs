using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Zalihe.Application.Channels;
using Zalihe.Application.Common;

namespace Zalihe.Infrastructure.Security;

public class DataProtectionCredentialProtector(IDataProtectionProvider provider) : ICredentialProtector
{
    // The purpose isolates these secrets from other uses of Data Protection (e.g. sign-in cookies).
    private readonly IDataProtector _protector = provider.CreateProtector("Zalihe.SalesChannels.Secrets.v1");

    public string Protect(string plainText) => _protector.Protect(plainText);

    public string Unprotect(string protectedText)
    {
        try
        {
            return _protector.Unprotect(protectedText);
        }
        catch (CryptographicException)
        {
            // A lost key ring is a channel problem the user can fix by entering the keys again, not a server error.
            throw new SalesChannelException(SalesChannelException.KeysUnreadable);
        }
    }
}
