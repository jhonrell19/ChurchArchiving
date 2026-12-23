"""PDF and Excel exports for the certificate activity report.

Staff choose what to export (part):
- "summary": parish letterhead, date range and filters, totals and the monthly
  summary table with a totals row. This is the default; it has no request list.
- "list": only the per-request list (reference numbers, no personal names).
PDF and Excel carry the same content for the same part.
"""
from datetime import datetime
from io import BytesIO

WINE = "783645"
BLUSH = "F4EEF0"
INK = "34292A"
PARISH = "Iglesia Filipina Independiente - Maragondon, Cavite"
PARTS = ("summary", "list")
SUMMARY_COLUMNS = ["Month", "Certificate", "Channel", "Status", "Requests", "Collected (PHP)"]
DETAIL_COLUMNS = ["Reference", "Date (PHT)", "Certificate", "Channel", "Status", "Payment", "Method", "Collected (PHP)"]
CHANNELS = {"online": "Online", "walk_in": "Walk-in", "imported": "Imported"}
METHODS = {"CASH": "Cash", "PAYMONGO_LIVE": "PayMongo", "QRPH_VERIFIED": "QR Ph", "PAYPAL_LIVE": "PayPal",
           "PAYPAL_SANDBOX": "PayPal (test)", "PAYMONGO_TEST": "PayMongo (test)"}


def _label(value, table):
    return table.get(value or "", (value or "-").replace("_", " ").title())


def summarize(rows):
    total_requests = sum(r["requests"] for r in rows)
    total_collected = sum(r["collected"] for r in rows)
    by_type = {}
    for r in rows:
        by_type[r["type"]] = by_type.get(r["type"], 0) + r["requests"]
    return total_requests, total_collected, by_type


def _filters_text(filters):
    parts = [f"{k.title()}: {v}" for k, v in filters.items() if v]
    return "; ".join(parts) if parts else "None"


def build_xlsx(heading, start, end, rows, details, filters, generated=None, part="summary"):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    generated = generated or datetime.now()
    workbook = Workbook()
    head_fill = PatternFill("solid", fgColor=WINE)
    band_fill = PatternFill("solid", fgColor=BLUSH)
    thin = Side(style="thin", color="E5D6DA")
    peso = '"₱"#,##0'

    def sheet_with_header(sheet, title, columns):
        sheet.append([PARISH])
        sheet.append([f"{title}: {heading}"])
        sheet.append([f"Period: {start} to {end}", None, None, f"Generated: {generated:%Y-%m-%d %H:%M}"])
        sheet.append([f"Filters: {_filters_text(filters)}"])
        sheet.append([])
        sheet["A1"].font = Font(bold=True, size=14, color=WINE)
        sheet["A2"].font = Font(bold=True, size=12, color=INK)
        sheet.append(columns)
        header_row = sheet.max_row
        for cell in sheet[header_row]:
            cell.fill, cell.font = head_fill, Font(bold=True, color="FFFFFF")
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        return header_row

    sheets = []
    if part == "list":
        workbook.remove(workbook.active)
    else:
      summary = workbook.active
      summary.title = "Summary"
      header_row = sheet_with_header(summary, "Certificate activity", SUMMARY_COLUMNS)
      for index, r in enumerate(rows):
          summary.append([r["month"], r["type"].title(), _label(r["channel"], CHANNELS), r["status"], r["requests"], r["collected"]])
          row = summary[summary.max_row]
          for cell in row:
              cell.border = Border(bottom=thin)
              if index % 2:
                  cell.fill = band_fill
          row[5].number_format = peso
      first_data, last_data = header_row + 1, summary.max_row
      summary.append(["Total", None, None, None,
                      f"=SUM(E{first_data}:E{last_data})" if rows else 0,
                      f"=SUM(F{first_data}:F{last_data})" if rows else 0])
      for cell in summary[summary.max_row]:
          cell.font = Font(bold=True, color=WINE)
          cell.border = Border(top=Side(style="medium", color=WINE))
      summary[summary.max_row][5].number_format = peso
      if rows:
          summary.auto_filter.ref = f"A{header_row}:F{last_data}"
      _, _, by_type = summarize(rows)
      summary.append([])
      summary.append(["Requests by certificate"])
      summary[summary.max_row][0].font = Font(bold=True, color=WINE)
      for kind, count in sorted(by_type.items()):
          summary.append([kind.title(), None, None, None, count])
      for column, width in zip("ABCDEF", (12, 16, 12, 14, 12, 18)):
          summary.column_dimensions[column].width = width
      summary.freeze_panes = f"A{header_row + 1}"
      sheets.append(summary)

    if part == "list":
      detail = workbook.create_sheet("Requests")
      header_row = sheet_with_header(detail, "Request list", DETAIL_COLUMNS)
      for index, d in enumerate(details):
          detail.append([d["reference"], d["date"], d["type"].title(), _label(d["channel"], CHANNELS), d["status"],
                         d["payment"], _label(d["method"], METHODS), d["collected"]])
          row = detail[detail.max_row]
          row[0].data_type = "s"
          for cell in row:
              cell.border = Border(bottom=thin)
              if index % 2:
                  cell.fill = band_fill
          row[7].number_format = peso
      if details:
          detail.auto_filter.ref = f"A{header_row}:{get_column_letter(len(DETAIL_COLUMNS))}{detail.max_row}"
      for column, width in zip("ABCDEFGH", (15, 18, 14, 11, 12, 11, 15, 16)):
          detail.column_dimensions[column].width = width
      detail.freeze_panes = f"A{header_row + 1}"
      sheets.append(detail)

    for sheet in sheets:
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.fitToWidth = 1
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.print_title_rows = f"{header_row}:{header_row}"
    output = BytesIO()
    workbook.save(output)
    output.seek(0)
    return output


def build_pdf(heading, start, end, rows, details, filters, generated=None, part="summary"):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    generated = generated or datetime.now()
    wine, blush, ink = colors.HexColor("#" + WINE), colors.HexColor("#" + BLUSH), colors.HexColor("#" + INK)
    styles = getSampleStyleSheet()
    title = ParagraphStyle("t", parent=styles["Title"], textColor=wine, fontSize=17, spaceAfter=2, alignment=0)
    sub = ParagraphStyle("s", parent=styles["Normal"], textColor=ink, fontSize=10, leading=14)
    section = ParagraphStyle("h", parent=styles["Heading2"], textColor=wine, fontSize=13, spaceBefore=10, spaceAfter=6)
    total_requests, total_collected, by_type = summarize(rows)

    def money(value):
        return f"PHP {value:,.0f}"

    def table_style(has_total):
        commands = [
            ("BACKGROUND", (0, 0), (-1, 0), wine), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTSIZE", (0, 0), (-1, -1), 9),
            ("ROWBACKGROUNDS", (0, 1), (-1, -2 if has_total else -1), [colors.white, blush]),
            ("LINEBELOW", (0, 0), (-1, -1), 0.25, colors.HexColor("#E5D6DA")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]
        if has_total:
            commands += [("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"), ("TEXTCOLOR", (0, -1), (-1, -1), wine),
                         ("LINEABOVE", (0, -1), (-1, -1), 1, wine)]
        return TableStyle(commands)

    story = [
        Paragraph(PARISH, sub),
        Paragraph(f"{'Request list' if part == 'list' else 'Certificate activity'} - {heading}", title),
        Paragraph(f"Period: <b>{start}</b> to <b>{end}</b> &nbsp;&nbsp; Filters: {_filters_text(filters)}", sub),
        Spacer(1, 4 * mm),
    ]
    cards = Table([["Total requests", "Collected (verified payments)", "By certificate"],
                   [str(total_requests), money(total_collected),
                    ", ".join(f"{k.title()}: {v}" for k, v in sorted(by_type.items())) or "-"]],
                  colWidths=[55 * mm, 75 * mm, 120 * mm])
    cards.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), blush), ("TEXTCOLOR", (0, 0), (-1, 0), ink), ("FONTSIZE", (0, 0), (-1, 0), 9),
        ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"), ("FONTSIZE", (0, 1), (1, 1), 16), ("TEXTCOLOR", (0, 1), (-1, 1), wine),
        ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#E5D6DA")), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    if part != "list":
        story += [cards, Paragraph("Monthly summary", section)]
        data = [SUMMARY_COLUMNS] + [[r["month"], r["type"].title(), _label(r["channel"], CHANNELS), r["status"],
                                     str(r["requests"]), money(r["collected"])] for r in rows]
        data.append(["Total", "", "", "", str(total_requests), money(total_collected)])
        summary_table = Table(data, repeatRows=1, colWidths=[30 * mm, 40 * mm, 35 * mm, 35 * mm, 30 * mm, 45 * mm], hAlign="LEFT")
        summary_table.setStyle(table_style(True))
        summary_table.setStyle(TableStyle([("ALIGN", (4, 0), (5, -1), "RIGHT")]))
        story.append(summary_table)
    if part == "list" and details:
        detail_data = [DETAIL_COLUMNS] + [[d["reference"], d["date"], d["type"].title(), _label(d["channel"], CHANNELS),
                                           d["status"], d["payment"], _label(d["method"], METHODS), money(d["collected"])]
                                          for d in details]
        detail_table = Table(detail_data, repeatRows=1, hAlign="LEFT",
                             colWidths=[30 * mm, 38 * mm, 30 * mm, 25 * mm, 25 * mm, 22 * mm, 32 * mm, 35 * mm])
        detail_table.setStyle(table_style(False))
        detail_table.setStyle(TableStyle([("ALIGN", (7, 0), (7, -1), "RIGHT")]))
        story.append(detail_table)
    elif part == "list":
        story.append(Paragraph("No requests in this period.", sub))
    story += [Spacer(1, 4 * mm), Paragraph(
        "Collected amounts include only verified payments: cash receipts and live PayPal payments "
        "(older verified QR Ph and PayMongo payments are also counted). "
        "Test and unpaid requests count as requests with PHP 0 collected.", sub)]

    def decorate(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(wine)
        canvas.setLineWidth(2)
        width, height = landscape(A4)
        canvas.line(15 * mm, height - 10 * mm, width - 15 * mm, height - 10 * mm)
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(ink)
        canvas.drawString(15 * mm, 8 * mm, f"Smart Parish System - generated {generated:%Y-%m-%d %H:%M} PHT")
        canvas.drawRightString(width - 15 * mm, 8 * mm, f"Page {doc.page}")
        canvas.restoreState()

    output = BytesIO()
    SimpleDocTemplate(output, pagesize=landscape(A4), leftMargin=15 * mm, rightMargin=15 * mm,
                      topMargin=15 * mm, bottomMargin=15 * mm,
                      title=f"{'Request list' if part == 'list' else 'Certificate activity'} {start} to {end}").build(story, onFirstPage=decorate, onLaterPages=decorate)
    output.seek(0)
    return output
