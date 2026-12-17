using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using Zalihe.Infrastructure.Persistence;
using Zalihe.IntegrationTests.Infrastructure;

namespace Zalihe.IntegrationTests.Exports;

[Collection(ApiCollection.Name)]
public class ExportsTests(ZaliheApiFactory factory)
{
    private const string ItemHeader =
        "Šifra;Naziv;Barkod;Jedinica mere;Kategorija;Grupa;Nabavna cena;Prodajna cena;Minimalna zaliha;Stanje;Aktivan";

    private static async Task<string> ItemAsync(HttpClient client, object item)
    {
        var response = await client.PostAsJsonAsync("/api/items", item);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    private static async Task<string> MovementAsync(HttpClient client, string itemId, string kind, decimal quantity, string? note = null)
    {
        var response = await client.PostAsJsonAsync($"/api/items/{itemId}/movements", new { kind, quantity, note });
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("movement").GetProperty("id").GetString()!;
    }

    /// <summary>The API records movements as happening now; the period tests need them at exact times.</summary>
    private async Task MovementAtAsync(string movementId, DateTimeOffset at)
    {
        using var scope = factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.ExecuteSqlAsync(
            $"""UPDATE "StockMovements" SET "OccurredAt" = {at} WHERE "Id" = {Guid.Parse(movementId)}""");
    }

    /// <summary>The file's bytes, its lines (without the BOM) and the response, after checking it is CSV.</summary>
    private static async Task<(byte[] Bytes, string[] Lines, HttpResponseMessage Response)> CsvAsync(HttpClient client, string url)
    {
        var response = await client.GetAsync(url);
        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.ShouldBe("text/csv");
        var bytes = await response.Content.ReadAsByteArrayAsync();
        var text = new UTF8Encoding(false).GetString(bytes);
        return (bytes, text.TrimStart('﻿').Split("\r\n", StringSplitOptions.RemoveEmptyEntries), response);
    }

    [Fact]
    public async Task Items_Company_WritesExcelReadyFileWithStock()
    {
        // Arrange
        var client = await factory.CreateSignedInClientAsync();
        var coffee = await ItemAsync(client, new
        {
            name = "Kafa Čajetina", sku = "KAFA-1", unit = "kg", barcode = "8600000000017", category = "Kafa",
            groupName = "Kafe", purchasePrice = 1234.5m, salePrice = 1990m, minStock = 2.5m,
        });
        await MovementAsync(client, coffee, "receipt", 7.25m);
        var old = await ItemAsync(client, new { name = "Stari artikal", sku = "STARO", unit = "kom" });
        (await client.PostAsync($"/api/items/{old}/deactivate", null)).EnsureSuccessStatusCode();

        // Act
        var (bytes, lines, response) = await CsvAsync(client, "/api/exports/items");

        // Assert
        bytes.Take(3).ShouldBe(new byte[] { 0xEF, 0xBB, 0xBF });
        response.Content.Headers.ContentDisposition!.FileNameStar.ShouldStartWith("lagerko-artikli-");
        response.Headers.CacheControl!.NoStore.ShouldBeTrue();
        lines.ShouldBe([
            ItemHeader,
            "KAFA-1;Kafa Čajetina;8600000000017;kg;Kafa;Kafe;1234,50;1990,00;2,5;7,25;Da",
            "STARO;Stari artikal;;kom;;;;;0;0;Ne",
        ]);
    }

    [Fact]
    public async Task Items_TextExcelWouldRunOrSplit_IsNeutralizedAndQuoted()
    {
        // Arrange
        var client = await factory.CreateSignedInClientAsync();
        await ItemAsync(client, new { name = "=HYPERLINK(\"http://x\")", sku = "A1", unit = "kom" });
        await ItemAsync(client, new { name = "Majica; crna \"basic\"", sku = "B2", unit = "kom" });

        // Act
        var (_, lines, _) = await CsvAsync(client, "/api/exports/items");

        // Assert
        lines[1].ShouldStartWith("A1;\"'=HYPERLINK(\"\"http://x\"\")\";");
        lines[2].ShouldStartWith("B2;\"Majica; crna \"\"basic\"\"\";");
    }

    [Fact]
    public async Task Items_EnglishUser_EnglishHeadersAndUnitsButStillDecimalComma()
    {
        // Arrange
        var client = await factory.CreateSignedInClientAsync();
        (await client.PutAsJsonAsync("/api/account/profile", new { name = "Ana", language = "en" })).EnsureSuccessStatusCode();
        await ItemAsync(client, new { name = "Tea", sku = "T1", unit = "kom", salePrice = 2.5m });

        // Act
        var (_, lines, response) = await CsvAsync(client, "/api/exports/items");

        // Assert
        lines[0].ShouldBe("SKU;Name;Barcode;Unit;Category;Group;Purchase price;Sale price;Minimum stock;Stock;Active");
        lines[1].ShouldBe("T1;Tea;;pcs;;;;2,50;0;0;Yes");
        response.Content.Headers.ContentDisposition!.FileNameStar.ShouldStartWith("lagerko-items-");
    }

    [Fact]
    public async Task Exports_OtherCompanysData_IsNotIncluded()
    {
        // Arrange
        var other = await factory.CreateSignedInClientAsync();
        await MovementAsync(other, await ItemAsync(other, new { name = "Tuđe", sku = "TUDJE", unit = "kom" }), "receipt", 5);
        var client = await factory.CreateSignedInClientAsync();
        await MovementAsync(client, await ItemAsync(client, new { name = "Moje", sku = "MOJE", unit = "kom" }), "receipt", 1);

        // Act
        var (_, items, _) = await CsvAsync(client, "/api/exports/items");
        var (_, movements, _) = await CsvAsync(client, $"/api/exports/movements?from=2000-01-01&to={DateTime.UtcNow.AddDays(1):yyyy-MM-dd}");

        // Assert
        items.Skip(1).ShouldAllBe(line => line.StartsWith("MOJE;"));
        items.Length.ShouldBe(2);
        movements.Length.ShouldBe(2);
        movements[1].ShouldContain(";MOJE;");
    }

    [Fact]
    public async Task Movements_Period_CoversWholeDaysInSerbianTime()
    {
        // Arrange: 10 March 2026 in Serbia (UTC+1) runs from 9 March 23:00 to 10 March 23:00 UTC.
        var client = await factory.CreateSignedInClientAsync();
        var item = await ItemAsync(client, new { name = "Kafa", sku = "KAFA", unit = "kom" });
        var before = await MovementAsync(client, item, "receipt", 100);
        var first = await MovementAsync(client, item, "sale", 3, note: "Instagram");
        var last = await MovementAsync(client, item, "receipt", 1.5m);
        var after = await MovementAsync(client, item, "receipt", 9);
        await MovementAtAsync(before, new DateTimeOffset(2026, 3, 9, 22, 59, 0, TimeSpan.Zero));
        await MovementAtAsync(first, new DateTimeOffset(2026, 3, 9, 23, 0, 0, TimeSpan.Zero));
        await MovementAtAsync(last, new DateTimeOffset(2026, 3, 10, 22, 59, 0, TimeSpan.Zero));
        await MovementAtAsync(after, new DateTimeOffset(2026, 3, 10, 23, 0, 0, TimeSpan.Zero));

        // Act
        var (_, lines, response) = await CsvAsync(client, "/api/exports/movements?from=2026-03-10&to=2026-03-10");

        // Assert
        response.Content.Headers.ContentDisposition!.FileNameStar.ShouldBe("lagerko-kretanja-2026-03-10-2026-03-10.csv");
        lines.ShouldBe([
            "Datum;Šifra;Artikal;Vrsta;Količina;Jedinica mere;Izvor;Referenca;Napomena;Korisnik",
            "2026-03-10 00:00;KAFA;Kafa;Prodaja;-3;kom;Ručno;;Instagram;Miljan",
            "2026-03-10 23:59;KAFA;Kafa;Prijem;1,5;kom;Ručno;;;Miljan",
        ]);
    }

    [Fact]
    public async Task Movements_EndBeforeStart_Returns400WithCode()
    {
        // Arrange
        var client = await factory.CreateSignedInClientAsync();

        // Act
        var response = await client.GetAsync("/api/exports/movements?from=2026-03-10&to=2026-03-09");

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var error = (await response.ReadProblemAsync()).GetProperty("errors")[0];
        error.GetProperty("code").GetString().ShouldBe("export.range_invalid");
        error.GetProperty("field").GetString().ShouldBe("to");
    }

    [Fact]
    public async Task Movements_WithoutPeriod_Returns400()
    {
        // Arrange
        var client = await factory.CreateSignedInClientAsync();

        // Act
        var response = await client.GetAsync("/api/exports/movements");

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData("manager", HttpStatusCode.OK)]
    [InlineData("employee", HttpStatusCode.Forbidden)]
    public async Task Exports_ByRole_OnlyAdminsAndManagers(string role, HttpStatusCode expected)
    {
        // Arrange
        var owner = await factory.CreateSignedInClientAsync();
        var user = await factory.CreateInvitedClientAsync(owner, role);

        // Act
        var items = await user.GetAsync("/api/exports/items");
        var movements = await user.GetAsync("/api/exports/movements?from=2026-01-01&to=2026-01-31");

        // Assert
        items.StatusCode.ShouldBe(expected);
        movements.StatusCode.ShouldBe(expected);
    }

    [Fact]
    public async Task Exports_Anonymous_Returns401()
    {
        // Act
        var response = await factory.CreateClient().GetAsync("/api/exports/items");

        // Assert
        response.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
    }
}
