using System.Net;
using System.Net.Http.Json;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using Zalihe.Application.Channels;
using Zalihe.Application.Common;
using Zalihe.Application.Orders;
using Zalihe.Domain.Channels;
using Zalihe.Infrastructure.Persistence;
using Zalihe.Infrastructure.Tenancy;
using Zalihe.IntegrationTests.Infrastructure;

namespace Zalihe.IntegrationTests.Channels;

[Collection(ApiCollection.Name)]
public class DisconnectTests(ZaliheApiFactory factory)
{
    private const string Key = "ck_1234567890abcdef";
    private const string Secret = "cs_1234567890abcdef";

    private static object Connect(string baseUrl = "zrno.rs") => new { baseUrl, consumerKey = Key, consumerSecret = Secret };

    private string DeliveryUrl(Guid channelId) =>
        factory.Services.GetRequiredService<WebhookSettings>().WooCommerceDeliveryUrl(channelId);

    /// <summary>The shop lists our two order webhooks and another plugin's, and accepts every other call.</summary>
    private void ShopHasWebhooks(Guid channelId) =>
        factory.Shop.RespondWith(request =>
        {
            var url = request.RequestUri!.ToString();
            if (request.Method == HttpMethod.Get && url.Contains("/webhooks?", StringComparison.Ordinal))
            {
                return FakeShopHandler.Json(url.EndsWith("&page=1", StringComparison.Ordinal)
                    ? $$"""
                        [
                          {"id":7,"delivery_url":"{{DeliveryUrl(channelId)}}"},
                          {"id":8,"delivery_url":"{{DeliveryUrl(channelId)}}"},
                          {"id":9,"delivery_url":"https://drugi-plugin.example/hook"}
                        ]
                        """
                    : "[]");
            }

            return FakeShopHandler.Json("{}");
        });

    private static async Task<JsonElement> DisconnectAsync(HttpClient client, Guid channelId)
    {
        var response = await client.PostAsync($"/api/channels/{channelId}/disconnect", null);
        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private async Task<SalesChannel> StoredAsync(Guid channelId)
    {
        using var scope = factory.Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().SalesChannels
            .IgnoreQueryFilters().AsNoTracking().SingleAsync(c => c.Id == channelId);
    }

    private async Task<T> AsCompanyOfAsync<T>(Guid channelId, Func<IServiceProvider, Task<T>> act)
    {
        using var scope = factory.Services.CreateScope();
        var tenantId = (await StoredAsync(channelId)).TenantId;
        scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenantId);
        return await act(scope.ServiceProvider);
    }

    [Fact]
    public async Task Disconnect_ConnectedShop_DeletesOnlyOurWebhooksAndForgetsTheKeys()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);

        // Act
        var result = await DisconnectAsync(client, channelId);

        // Assert
        result.GetProperty("webhooksRemoved").GetBoolean().ShouldBeTrue();
        result.GetProperty("channel").GetProperty("status").GetString().ShouldBe("disconnected");

        var deleted = factory.Shop.Requests.Where(r => r.Method == HttpMethod.Delete).Select(r => r.RequestUri!.AbsolutePath).ToList();
        deleted.ShouldBe(["/wp-json/wc/v3/webhooks/7", "/wp-json/wc/v3/webhooks/8"], ignoreOrder: true);
        factory.Shop.Requests.ShouldNotContain(r => r.Method == HttpMethod.Post || r.Method == HttpMethod.Put);

        var stored = await StoredAsync(channelId);
        stored.Status.ShouldBe(SalesChannelStatus.Disconnected);
        stored.EncryptedCredentials.ShouldBeNull();
        stored.EncryptedWebhookSecret.ShouldBeNull();
    }

    [Fact]
    public async Task Disconnect_ShopUnreachable_DisconnectsAnywayAndSaysTheWebhooksStayed()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("{}", HttpStatusCode.ServiceUnavailable));

        // Act
        var result = await DisconnectAsync(client, channelId);

        // Assert
        result.GetProperty("webhooksRemoved").GetBoolean().ShouldBeFalse();
        result.GetProperty("channel").GetProperty("status").GetString().ShouldBe("disconnected");
        (await StoredAsync(channelId)).EncryptedCredentials.ShouldBeNull();
    }

    [Fact]
    public async Task Disconnect_LinkedShop_KeepsLinksAndStock()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);

        // Act
        await DisconnectAsync(client, channelId);

        // Assert
        var summary = await client.GetFromJsonAsync<JsonElement>($"/api/channels/{channelId}/summary");
        summary.GetProperty("linkedProducts").GetInt32().ShouldBe(2);
        (await LinkedShop.StockAsync(client, "KF-ETI-250")).ShouldBe(24m);
        var list = await client.GetFromJsonAsync<JsonElement[]>("/api/channels");
        list!.ShouldHaveSingleItem().GetProperty("status").GetString().ShouldBe("disconnected");
    }

    [Fact]
    public async Task Disconnect_AlreadyDisconnected_AnswersTheSameWithoutCallingTheShop()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);
        await DisconnectAsync(client, channelId);
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("{}"));

        // Act
        var result = await DisconnectAsync(client, channelId);

        // Assert
        result.GetProperty("channel").GetProperty("status").GetString().ShouldBe("disconnected");
        factory.Shop.Requests.ShouldBeEmpty();
    }

    [Fact]
    public async Task Webhook_AfterDisconnect_IsRefusedAndNotSaved()
    {
        // Arrange: the shop still sends with the old secret, e.g. because deleting the webhooks failed.
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        var secret = await AsCompanyOfAsync(channelId, services =>
            Task.FromResult(services.GetRequiredService<ICredentialProtector>().Unprotect(
                services.GetRequiredService<AppDbContext>().SalesChannels.Single(c => c.Id == channelId).EncryptedWebhookSecret!)));
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("{}", HttpStatusCode.ServiceUnavailable));
        await DisconnectAsync(client, channelId);

        const string body = """{"id":1042,"status":"processing","date_created_gmt":"2026-12-17T10:00:00","date_modified_gmt":"2026-12-17T10:00:00","line_items":[{"product_id":10,"variation_id":0,"quantity":2}]}""";
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/webhooks/woo/{channelId}")
        {
            Content = new StringContent(body, Encoding.UTF8, MediaTypeHeaderValue.Parse("application/json")),
        };
        request.Headers.Add("X-WC-Webhook-Topic", "order.created");
        request.Headers.Add("X-WC-Webhook-Signature",
            Convert.ToBase64String(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(body))));

        // Act
        var response = await factory.CreateClient().SendAsync(request);

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var scope = factory.Services.CreateScope();
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().WebhookEvents
            .IgnoreQueryFilters().AnyAsync(e => e.ChannelId == channelId)).ShouldBeFalse();
        (await LinkedShop.StockAsync(client, "KF-ETI-250")).ShouldBe(24m);
    }

    [Fact]
    public async Task SyncAndPush_AfterDisconnect_DoNotContactTheShop()
    {
        // Arrange: stock changes after the disconnect, so there is something to send.
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);
        await DisconnectAsync(client, channelId);
        var item = await LinkedShop.ItemAsync(client, "KF-ETI-250");
        (await client.PostAsJsonAsync($"/api/items/{item.GetProperty("id").GetString()}/movements",
            new { kind = "sale", quantity = 1 })).EnsureSuccessStatusCode();
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("[]"));

        // Act
        var sync = await AsCompanyOfAsync(channelId, s => s.GetRequiredService<OrderSyncService>().SyncAsync(channelId, CancellationToken.None));
        var push = await AsCompanyOfAsync(channelId, s => s.GetRequiredService<StockPushService>().PushAsync(channelId, CancellationToken.None));
        var scheduled = await AsCompanyOfAsync(channelId, s => s.GetRequiredService<IAppDbContext>().ListAllChannelsAsync(CancellationToken.None));

        // Assert
        factory.Shop.Requests.ShouldBeEmpty();
        sync.MovementCount.ShouldBe(0);
        push.ShouldBe(new StockPushResult(0, 0, 0));
        scheduled.ShouldNotContain(c => c.ChannelId == channelId);
        var summary = await client.GetFromJsonAsync<JsonElement>($"/api/channels/{channelId}/summary");
        summary.GetProperty("pendingStock").GetInt32().ShouldBe(1); // sent once the shop is connected again
    }

    [Theory]
    [InlineData("GET", "products/preview")]
    [InlineData("POST", "check")]
    public async Task ShopCall_AfterDisconnect_ReturnsDisconnectedCode(string method, string path)
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);
        await DisconnectAsync(client, channelId);
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("[]"));

        // Act
        var response = await client.SendAsync(new HttpRequestMessage(new HttpMethod(method), $"/api/channels/{channelId}/{path}"));

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors")[0].GetProperty("code").GetString().ShouldBe("channel.disconnected");
        factory.Shop.Requests.ShouldBeEmpty();
    }

    [Fact]
    public async Task Connect_SameShopAfterDisconnect_ConnectsTheSameChannelWithItsLinks()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);
        await DisconnectAsync(client, channelId);
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("[]"));

        // Act
        var response = await client.PostAsJsonAsync("/api/channels/woocommerce", Connect("https://zrno.rs/"));

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.Created);
        var channel = await response.Content.ReadFromJsonAsync<JsonElement>();
        channel.GetProperty("id").GetGuid().ShouldBe(channelId);
        channel.GetProperty("status").GetString().ShouldBe("connected");
        factory.Shop.Requests.ShouldContain(r => r.Method == HttpMethod.Post && r.RequestUri!.AbsolutePath.EndsWith("/webhooks"));
        (await StoredAsync(channelId)).EncryptedCredentials.ShouldNotBeNull();
        var summary = await client.GetFromJsonAsync<JsonElement>($"/api/channels/{channelId}/summary");
        summary.GetProperty("linkedProducts").GetInt32().ShouldBe(2);
    }

    [Fact]
    public async Task Connect_OtherShopAfterDisconnect_ReturnsOtherShopDisconnected()
    {
        // Arrange
        var (client, channelId) = await LinkedShop.CreateAsync(factory);
        ShopHasWebhooks(channelId);
        await DisconnectAsync(client, channelId);
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("[]"));

        // Act
        var withKeys = await client.PostAsJsonAsync("/api/channels/woocommerce", Connect("drugaprodavnica.rs"));
        var withApproval = await client.PostAsJsonAsync("/api/channels/woocommerce/authorizations", new { baseUrl = "drugaprodavnica.rs" });

        // Assert
        withKeys.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await withKeys.ReadProblemAsync()).GetProperty("errors")[0].GetProperty("code").GetString().ShouldBe("channel.other_shop_disconnected");
        withApproval.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await withApproval.ReadProblemAsync()).GetProperty("errors")[0].GetProperty("code").GetString().ShouldBe("channel.other_shop_disconnected");
        factory.Shop.Requests.ShouldBeEmpty();
    }

    [Fact]
    public async Task Disconnect_OtherCompanysShop_ReturnsNotFoundAndLeavesItConnected()
    {
        // Arrange
        var (_, channelId) = await LinkedShop.CreateAsync(factory);
        var other = await factory.CreateSignedInClientAsync();
        factory.Shop.RespondWith(_ => FakeShopHandler.Json("[]"));

        // Act
        var response = await other.PostAsync($"/api/channels/{channelId}/disconnect", null);

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await StoredAsync(channelId)).Status.ShouldBe(SalesChannelStatus.Connected);
        factory.Shop.Requests.ShouldBeEmpty();
    }

    [Theory]
    [InlineData("manager")]
    [InlineData("employee")]
    public async Task Disconnect_NotAnAdmin_IsForbidden(string role)
    {
        // Arrange
        var (owner, channelId) = await LinkedShop.CreateAsync(factory);
        var user = await factory.CreateInvitedClientAsync(owner, role);

        // Act
        var response = await user.PostAsync($"/api/channels/{channelId}/disconnect", null);

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        (await StoredAsync(channelId)).Status.ShouldBe(SalesChannelStatus.Connected);
    }
}
