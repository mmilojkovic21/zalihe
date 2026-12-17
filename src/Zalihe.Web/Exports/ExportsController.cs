using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Zalihe.Application.Alerts;
using Zalihe.Application.Exports;
using Zalihe.Infrastructure.Exports;
using Zalihe.Web.Auth;
using Zalihe.Web.Errors;

namespace Zalihe.Web.Exports;

/// <summary>
/// The company's data as CSV files for Excel, for admins and managers: ";" between columns, a decimal
/// comma, UTF-8 with a BOM, headers in the user's language.
/// </summary>
[ApiController]
[Authorize(Policy = Policies.Manager)]
[Route("api/exports")]
[ProducesResponseType<ProblemDetails>(StatusCodes.Status401Unauthorized, "application/problem+json")]
[ProducesResponseType<ProblemDetails>(StatusCodes.Status403Forbidden, "application/problem+json")]
public class ExportsController(ExportService exports, CsvExports csv, TimeProvider time) : ControllerBase
{
    /// <summary>Every item, inactive ones too, with its prices, minimum stock and current stock.</summary>
    [HttpGet("items", Name = "ExportItems")]
    [ProducesResponseType<Stream>(StatusCodes.Status200OK, "text/csv")]
    public async Task<IActionResult> Items(CancellationToken ct)
    {
        var rows = await exports.ListItemsAsync(ct);
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(time.GetUtcNow(), LowStockAlertService.Zone).Date);
        return Csv(await csv.ItemsAsync(rows, today, ct));
    }

    /// <summary>Stock movements from the start of <paramref name="from"/> to the end of <paramref name="to"/> (days in Serbian time), oldest first.</summary>
    [HttpGet("movements", Name = "ExportMovements")]
    [ProducesResponseType<Stream>(StatusCodes.Status200OK, "text/csv")]
    [ProducesResponseType<ApiProblemDetails>(StatusCodes.Status400BadRequest, "application/problem+json")]
    public async Task<IActionResult> Movements(
        [FromQuery, Required(ErrorMessage = "validation.required")] DateOnly? from,
        [FromQuery, Required(ErrorMessage = "validation.required")] DateOnly? to,
        CancellationToken ct)
    {
        var (rows, error) = await exports.ListMovementsAsync(from!.Value, to!.Value, ct);
        if (error is not null)
        {
            return ApiProblems.Result(HttpContext, StatusCodes.Status400BadRequest, ApiProblems.ValidationFailed, [error]);
        }

        return Csv(await csv.MovementsAsync(rows!, from.Value, to.Value, ct));
    }

    private FileContentResult Csv(CsvExportFile file)
    {
        // The company's data: never kept in a shared cache.
        Response.Headers.CacheControl = "private, no-store";
        return File(file.Content, "text/csv; charset=utf-8", file.FileName);
    }
}
