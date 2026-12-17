using System.Globalization;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Localization;
using Zalihe.Application.Alerts;
using Zalihe.Application.Common;
using Zalihe.Application.Exports;
using Zalihe.Domain.Users;
using Zalihe.Infrastructure.Persistence;

namespace Zalihe.Infrastructure.Exports;

/// <summary>Marker for the export texts: ExportTexts.resx (Serbian, the default) and ExportTexts.en.resx.</summary>
public class ExportTexts;

public record CsvExportFile(byte[] Content, string FileName);

/// <summary>
/// Writes export files for Excel as it is set up in Serbia: UTF-8 with a BOM (so letters like "č" show
/// right), ";" between columns and a decimal comma, whatever the user's language. Headers and values
/// such as the unit are in the signed-in user's language; the Serbian headers are the ones the item
/// import recognizes, so an exported item file can be imported again.
/// </summary>
public class CsvExports(AppDbContext db, ICurrentUser currentUser, IStringLocalizer<ExportTexts> texts)
{
    private const char Separator = ';';

    public async Task<CsvExportFile> ItemsAsync(IReadOnlyList<ItemExportRow> rows, DateOnly today, CancellationToken ct)
    {
        var culture = await UserCultureAsync(ct);
        return InCulture(culture, () => Items(rows, today));
    }

    public async Task<CsvExportFile> MovementsAsync(IReadOnlyList<MovementExportRow> rows, DateOnly from, DateOnly to,
        CancellationToken ct)
    {
        var culture = await UserCultureAsync(ct);
        return InCulture(culture, () => Movements(rows, from, to));
    }

    private CsvExportFile Items(IReadOnlyList<ItemExportRow> rows, DateOnly today)
    {
        var csv = new StringBuilder();
        Line(csv, [T("Item_Sku"), T("Item_Name"), T("Item_Barcode"), T("Item_Unit"), T("Item_Category"), T("Item_Group"),
            T("Item_PurchasePrice"), T("Item_SalePrice"), T("Item_MinStock"), T("Item_Stock"), T("Item_Active")]);
        foreach (var r in rows)
        {
            Line(csv, [Text(r.Sku), Text(r.Name), Text(r.Barcode), T($"Unit_{r.Unit}"), Text(r.Category), Text(r.GroupName),
                Money(r.PurchasePrice), Money(r.SalePrice), Quantity(r.MinStock), Quantity(r.Stock), T(r.IsActive ? "Yes" : "No")]);
        }

        return new CsvExportFile(Encode(csv), T("ItemsFile", Day(today)));
    }

    private CsvExportFile Movements(IReadOnlyList<MovementExportRow> rows, DateOnly from, DateOnly to)
    {
        var csv = new StringBuilder();
        Line(csv, [T("Movement_Date"), T("Movement_Sku"), T("Movement_Item"), T("Movement_Type"), T("Movement_Quantity"),
            T("Movement_Unit"), T("Movement_Source"), T("Movement_Reference"), T("Movement_Note"), T("Movement_User")]);
        foreach (var r in rows)
        {
            var local = TimeZoneInfo.ConvertTime(r.OccurredAt, LowStockAlertService.Zone);
            Line(csv, [local.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture), Text(r.Sku), Text(r.ItemName),
                T($"Type_{r.Type}"), Quantity(r.Quantity), T($"Unit_{r.Unit}"), T($"Source_{r.Source}"), Text(r.ExternalRef),
                Text(r.Note), Text(r.UserName)]);
        }

        return new CsvExportFile(Encode(csv), T("MovementsFile", Day(from), Day(to)));
    }

    /// <summary>
    /// Writes one value as text. A value Excel would run as a formula (starting with =, +, -, @ or a
    /// control character, e.g. a product name from the shop) gets a leading apostrophe; one with ";",
    /// quotes or a line break is quoted.
    /// </summary>
    internal static string Text(string? value)
    {
        if (string.IsNullOrEmpty(value)) return "";
        if (value[0] is '=' or '+' or '-' or '@' or '\t' or '\r' or '\n') value = "'" + value;
        return value.IndexOfAny([Separator, '"', '\r', '\n']) >= 0 ? $"\"{value.Replace("\"", "\"\"")}\"" : value;
    }

    private static string Quantity(decimal value) => Number(value, "0.###");

    private static string Money(decimal? value) => value is { } v ? Number(v, "0.00") : "";

    // A decimal comma and no thousands separator: Serbian Excel reads "1234,5" as a number.
    private static string Number(decimal value, string format) =>
        value.ToString(format, CultureInfo.InvariantCulture).Replace('.', ',');

    private static string Day(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static void Line(StringBuilder csv, string[] values) => csv.Append(string.Join(Separator, values)).Append("\r\n");

    private static byte[] Encode(StringBuilder csv) => [.. Encoding.UTF8.GetPreamble(), .. Encoding.UTF8.GetBytes(csv.ToString())];

    private string T(string key, params object[] args) => texts[key, args];

    private async Task<CultureInfo> UserCultureAsync(CancellationToken ct)
    {
        var language = await db.Users.Where(u => u.Id == currentUser.UserId).Select(u => u.Language).SingleOrDefaultAsync(ct);
        return CultureInfo.GetCultureInfo(language == Languages.English ? "en-US" : "sr-Latn-RS");
    }

    // The texts follow CurrentUICulture. Set here, around synchronous writing: a culture set inside an
    // async method doesn't carry back to its caller.
    private static CsvExportFile InCulture(CultureInfo culture, Func<CsvExportFile> write)
    {
        var previous = CultureInfo.CurrentUICulture;
        CultureInfo.CurrentUICulture = culture;
        try
        {
            return write();
        }
        finally
        {
            CultureInfo.CurrentUICulture = previous;
        }
    }
}
