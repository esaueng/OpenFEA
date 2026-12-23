import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import regularFontUrl from "./fonts/IBMPlexSans-Regular.ttf?url";
import semiBoldFontUrl from "./fonts/IBMPlexSans-SemiBold.ttf?url";
import { QUALITY_STATUS_LABEL, type ConditionalAssessment } from "../resultQuality";
import { displayUnitText } from "../unitDisplay";
import type { ReportBoundaryFigure, ReportChart, ReportData, ReportFigure, ReportRow, ReportTable } from "./reportTypes";
import { REPORT_LAYOUT, REPORT_THEME, REPORT_TYPE } from "./reportTheme";

const FONT_FAMILY = "IBMPlexSans";
const BUILTIN_FONT = "helvetica";
const FOOTER_GAP = 7;
/** Mesh / solver / study lines above the page footer on the cover. */
const COVER_FOOTER_HEIGHT = 15;
/** Plot area of a curve, the room its value labels take on the left and its frequency labels below. */
const CHART_HEIGHT = 58;
const CHART_LABEL_WIDTH = 14;
const CHART_AXIS_SPACE = 11;

const VERDICT_COLORS: Record<ConditionalAssessment["status"], { color: string; fill: string }> = {
  pass: { color: REPORT_THEME.success, fill: REPORT_THEME.successSoft },
  conditional: { color: REPORT_THEME.accent, fill: REPORT_THEME.accentSoft },
  warning: { color: REPORT_THEME.warning, fill: REPORT_THEME.warningSoft },
  fail: { color: REPORT_THEME.error, fill: REPORT_THEME.errorSoft },
  unknown: { color: REPORT_THEME.warning, fill: REPORT_THEME.warningSoft }
};

const STATUS_COLORS: Record<string, string> = {
  [QUALITY_STATUS_LABEL.pass]: REPORT_THEME.success,
  [QUALITY_STATUS_LABEL.check]: REPORT_THEME.warning,
  [QUALITY_STATUS_LABEL.concern]: REPORT_THEME.error
};

let fontAssetsPromise: Promise<{ regular: string; semiBold: string } | null> | null = null;
let logoAssetPromise: Promise<string | null> | null = null;

export async function renderReportPdf(data: ReportData): Promise<Blob> {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: data.pageFormat,
    compress: true,
    putOnlyUsedFonts: true
  });
  const fontFamily = await registerReportFonts(doc);
  const logo = await loadLogo();
  const report = new PdfReport(doc, data, fontFamily);

  report.cover(logo);
  report.modelDefinition();
  report.results();
  report.drawFooters();

  return new Blob([doc.output("arraybuffer")], { type: "application/pdf" });
}

interface TableOptions {
  compact?: boolean;
  columnShares?: readonly number[];
  statusColumn?: number;
}

const COMPACT_TABLE_TYPE = 8.6;
const KEY_VALUE_SHARES = [0.38, 0.62] as const;

function keyValues(rows: readonly ReportRow[]): ReportTable {
  return { headers: ["Item", "Value"], rows: rows.map((row) => [row.label, row.value]) };
}

class PdfReport {
  private y: number = REPORT_LAYOUT.margin;
  private sections = 0;
  private readonly pageWidth: number;
  private readonly pageHeight: number;
  private readonly contentWidth: number;

  constructor(
    private readonly doc: jsPDF,
    private readonly data: ReportData,
    private readonly fontFamily: string
  ) {
    this.pageWidth = doc.internal.pageSize.getWidth();
    this.pageHeight = doc.internal.pageSize.getHeight();
    this.contentWidth = this.pageWidth - REPORT_LAYOUT.margin * 2;
  }

  /**
   * Cover order (plan 035 increment 6): brand line → title and one-line context →
   * verdict box → non-production callout → 4-up KPI row under a rule → the primary
   * figure filling what is left → mesh and solver footer.
   */
  cover(logo: string | null): void {
    this.drawBrandHeader(logo);
    this.y = 42;
    this.text(this.data.title, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.title, REPORT_THEME.ink, "bold");
    this.y += 7;
    const context = this.splitText(this.data.coverContext, this.contentWidth, 10.5)[0] ?? this.data.coverContext;
    this.text(context, REPORT_LAYOUT.margin, this.y, 10.5, REPORT_THEME.inkMuted);
    this.y += 7;

    this.verdictBox();
    if (this.data.provenanceTier !== "production_fea") {
      this.callout(this.data.provenanceLabel);
    }
    this.kpiRow();

    const footerTop = this.pageHeight - REPORT_LAYOUT.footerHeight - COVER_FOOTER_HEIGHT;
    const [primary] = this.data.figures;
    if (primary) this.figure(primary, Math.max(42, footerTop - this.y - 2), { fill: true });
    this.coverFooter(footerTop);
  }

  modelDefinition(): void {
    this.addPage();
    this.section("Geometry", keyValues(this.data.geometry));
    this.subsection("Geometry files", this.data.geometryFiles);

    this.section("Material", this.data.materials);
    this.subsection("Manufacturing", this.data.manufacturing);

    // Keep the heading with the figure: like result figures, the boundary view
    // claims most of the remaining page when it strands below a heading.
    this.sectionHeading("Boundary conditions", 130);
    this.boundaryFigure(this.data.boundaryFigure, 108);
    this.subsection("Supports", this.data.supports);
    this.subsection("Loads", this.data.loads);

    this.section("Mesh", keyValues(this.data.mesh));
    if (this.data.meshConvergence) this.subsection("Mesh convergence", this.data.meshConvergence);
    if (this.data.meshQuality) this.subsection("Mesh quality", keyValues(this.data.meshQuality));

    this.section("Solver", keyValues(this.data.solver));
  }

  results(): void {
    // Keep the heading with its first figure: a figure claims up to 96mm, so a
    // heading that fits alone in less strands itself above a page break.
    this.sectionHeading("Result figures", 108);
    for (const figure of this.data.figures) {
      this.ensureSpace(36);
      this.figure(figure, 82);
    }

    for (const chart of this.data.charts ?? []) this.chart(chart);

    this.section("Results", keyValues(this.data.results));
    if (this.data.loadCapacity.length) {
      this.subsection("Load capacity (reverse check)", { ...keyValues(this.data.loadCapacity), footnote: this.data.loadCapacityNote });
    }
    if (this.data.transientResults.length) this.subsection("Transient results", keyValues(this.data.transientResults));
    for (const { title, table } of this.data.analysisTables ?? []) this.subsection(title, table);
    if (this.data.naturalFrequencies) this.subsection("Natural frequencies", this.data.naturalFrequencies);
    if (this.data.massParticipation) this.subsection("Modal mass participation", this.data.massParticipation, { compact: true });

    this.section("Result quality", this.data.resultQuality, { compact: true, columnShares: [0.18, 0.2, 0.1, 0.52], statusColumn: 2 });

    const diagnostics = this.data.diagnostics.length ? this.data.diagnostics : ["The solver reported no warnings for this result."];
    this.sectionHeading("Diagnostics and limitations", 13 + this.bulletHeight(diagnostics[0]!));
    for (const diagnostic of diagnostics) this.bullet(diagnostic);
  }

  drawFooters(): void {
    const pageCount = this.doc.getNumberOfPages();
    for (let page = 1; page <= pageCount; page += 1) {
      this.doc.setPage(page);
      const ruleY = this.pageHeight - REPORT_LAYOUT.footerHeight;
      this.doc.setDrawColor(REPORT_THEME.hairline);
      this.doc.setLineWidth(0.15);
      this.doc.line(REPORT_LAYOUT.margin, ruleY, this.pageWidth - REPORT_LAYOUT.margin, ruleY);
      this.text("Generated by OpenFEA - fea.esau.app", REPORT_LAYOUT.margin, ruleY + 4, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
      this.text(`Page ${page} of ${pageCount}`, this.pageWidth - REPORT_LAYOUT.margin, ruleY + 4, REPORT_TYPE.caption, REPORT_THEME.inkMuted, "normal", "right");
      this.text(this.data.footerDisclaimer, this.pageWidth / 2, ruleY + 7.5, 6.5, REPORT_THEME.inkMuted, "normal", "center");
    }
  }

  private drawBrandHeader(logo: string | null): void {
    if (logo) {
      this.doc.addImage(logo, "PNG", REPORT_LAYOUT.margin, REPORT_LAYOUT.margin - 2, 10, 10, undefined, "FAST");
    } else {
      this.doc.setFillColor(REPORT_THEME.accent);
      this.doc.roundedRect(REPORT_LAYOUT.margin, REPORT_LAYOUT.margin - 2, 10, 10, 1.5, 1.5, "F");
      this.text("O", REPORT_LAYOUT.margin + 5, REPORT_LAYOUT.margin + 5.2, 12, "#ffffff", "bold", "center");
    }
    this.text("OpenFEA", REPORT_LAYOUT.margin + 14, REPORT_LAYOUT.margin + 5.2, 15, REPORT_THEME.ink, "bold");
    this.text(this.data.reportDate, this.pageWidth - REPORT_LAYOUT.margin, REPORT_LAYOUT.margin + 4.2, REPORT_TYPE.body, REPORT_THEME.inkMuted, "normal", "right");
    this.doc.setDrawColor(REPORT_THEME.ink);
    this.doc.setLineWidth(0.5);
    this.doc.line(REPORT_LAYOUT.margin, REPORT_LAYOUT.margin + 11, this.pageWidth - REPORT_LAYOUT.margin, REPORT_LAYOUT.margin + 11);
  }

  /** The verdict and the reason for it, in a box tinted by how far it can be relied on. */
  private verdictBox(): void {
    const assessment = this.data.failureAssessment;
    const { color, fill } = VERDICT_COLORS[assessment.status];
    const padX = 4;
    const textX = REPORT_LAYOUT.margin + padX + 4;
    const lineHeight = 4.4;
    const textWidth = this.contentWidth - (textX - REPORT_LAYOUT.margin) - padX;
    const title = this.splitText(assessment.title, textWidth, REPORT_TYPE.body, "bold");
    const lines = this.splitText(assessment.message, textWidth, REPORT_TYPE.body);
    const height = 7 + (title.length + lines.length) * lineHeight;
    const top = this.y;

    this.doc.setFillColor(fill);
    this.doc.roundedRect(REPORT_LAYOUT.margin, top, this.contentWidth, height, 1.5, 1.5, "F");
    this.doc.setFillColor(color);
    this.doc.rect(REPORT_LAYOUT.margin, top, 1.2, height, "F");
    const baseline = top + 3.5 + lineHeight * 0.8;
    this.doc.circle(REPORT_LAYOUT.margin + padX + 1.2, baseline - 1.2, 1.1, "F");
    this.text(title, textX, baseline, REPORT_TYPE.body, REPORT_THEME.ink, "bold");
    this.text(lines, textX, baseline + title.length * lineHeight, REPORT_TYPE.body, REPORT_THEME.ink);
    this.y = top + height + 6;
  }

  /** Key results as a 4-up row under a rule; more than four wrap to another row. */
  private kpiRow(): void {
    const rows = this.data.keyResults;
    if (!rows.length) return;
    const perRow = Math.min(4, rows.length);
    const cellWidth = this.contentWidth / perRow;
    const labelSize = 6.4;
    const labelLineHeight = 2.7;
    this.doc.setDrawColor(REPORT_THEME.ink);
    this.doc.setLineWidth(0.5);
    this.doc.line(REPORT_LAYOUT.margin, this.y, this.pageWidth - REPORT_LAYOUT.margin, this.y);
    if (this.data.keyResultsOf) {
      this.y += 5;
      this.text(this.splitText(this.data.keyResultsOf, this.contentWidth, REPORT_TYPE.body, "bold")[0]!, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.body, REPORT_THEME.ink, "bold");
    }
    for (let start = 0; start < rows.length; start += perRow) {
      const top = this.y;
      const cells = rows.slice(start, start + perRow).map((row) => ({ ...row, lines: this.splitText(row.label.toUpperCase(), cellWidth - 4, labelSize) }));
      const labelHeight = (Math.max(...cells.map((cell) => cell.lines.length)) - 1) * labelLineHeight;
      const cellHeight = 15 + labelHeight;
      cells.forEach((row, index) => {
        const x = REPORT_LAYOUT.margin + index * cellWidth;
        if (index > 0) {
          this.doc.setDrawColor(REPORT_THEME.hairline);
          this.doc.setLineWidth(0.2);
          this.doc.line(x - 2, top + 2.5, x - 2, top + cellHeight - 1.5);
        }
        row.lines.forEach((line, lineIndex) => this.text(line, x, top + 5.5 + lineIndex * labelLineHeight, labelSize, REPORT_THEME.inkMuted));
        // Long values (e.g. "Unit missing") step down rather than run into the next cell.
        const size = this.splitText(row.value, cellWidth - 4, REPORT_TYPE.keyValue, "bold").length > 1 ? 10.5 : REPORT_TYPE.keyValue;
        const value = this.splitText(row.value, cellWidth - 4, size, "bold")[0] ?? row.value;
        this.text(value, x, top + 12.5 + labelHeight, size, REPORT_THEME.ink, "bold");
      });
      this.y = top + cellHeight;
    }
    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.setLineWidth(0.2);
    this.doc.line(REPORT_LAYOUT.margin, this.y, this.pageWidth - REPORT_LAYOUT.margin, this.y);
    this.y += 7;
  }

  /** Mesh counts first (what the reader checks), then solver provenance and units. */
  private coverFooter(top: number): void {
    const find = (rows: ReportRow[], label: string) => rows.find((row) => row.label === label)?.value;
    const nodes = find(this.data.mesh, "Nodes");
    const elements = find(this.data.mesh, "Elements");
    const elementType = find(this.data.mesh, "Element type");
    const mesh = [
      nodes && nodes !== "--" ? `${nodes} nodes` : undefined,
      elements && elements !== "--" ? `${elements} elements` : undefined,
      elementType && elementType !== "--" ? elementType : undefined
    ].filter(Boolean).join(" · ") || "Not available (--)";
    const solver = [find(this.data.coverMeta, "Solver"), find(this.data.coverMeta, "Version"), find(this.data.coverMeta, "Method")]
      .filter((value) => value && value !== "--")
      .join(" · ");
    const study = `${this.data.projectName} · ${this.data.studyName} · ${this.data.unitSystemLabel}`;
    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.setLineWidth(0.2);
    this.doc.line(REPORT_LAYOUT.margin, top, this.pageWidth - REPORT_LAYOUT.margin, top);
    const labelX = REPORT_LAYOUT.margin;
    const valueX = REPORT_LAYOUT.margin + 14;
    const valueWidth = this.contentWidth - 14;
    const lines: Array<[string, string]> = [["MESH", mesh], ["SOLVER", solver || "--"], ["STUDY", study]];
    lines.forEach(([label, value], index) => {
      const y = top + 4.2 + index * 3.6;
      this.text(label, labelX, y, 6.2, REPORT_THEME.inkMuted);
      this.text(this.splitText(value, valueWidth, REPORT_TYPE.caption)[0] ?? value, valueX, y, REPORT_TYPE.caption, REPORT_THEME.ink);
    });
  }

  private sectionHeading(title: string, keepTogether: number): void {
    this.ensureSpace(keepTogether);
    this.sections += 1;
    this.y += 2;
    this.text(`${this.sections}  ${title}`, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.section, REPORT_THEME.accent, "bold");
    this.y += 3;
    this.doc.setDrawColor(REPORT_THEME.accent);
    this.doc.setLineWidth(0.5);
    this.doc.line(REPORT_LAYOUT.margin, this.y, this.pageWidth - REPORT_LAYOUT.margin, this.y);
    this.y += 6;
  }

  private section(title: string, table: ReportTable, options?: TableOptions): void {
    this.sectionHeading(title, this.tableKeepTogether(table, options) + 13);
    this.table(table, options);
  }

  /** One curve on plain axes: grid lines at the value ticks, and the peak named at its point. */
  private chart({ title, curve, xLabel, yLabel, peakLabel, caption }: ReportChart): void {
    const captionLines = this.splitText(caption, this.contentWidth, REPORT_TYPE.caption);
    this.ensureSpace(CHART_HEIGHT + CHART_AXIS_SPACE + captionLines.length * 3.5 + 16);
    this.text(title, REPORT_LAYOUT.margin, this.y, 10, REPORT_THEME.ink, "bold");
    this.y += 5;
    this.text(yLabel, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
    this.y += 3;

    const left = REPORT_LAYOUT.margin + CHART_LABEL_WIDTH;
    const width = this.contentWidth - CHART_LABEL_WIDTH;
    const bottom = this.y + CHART_HEIGHT;
    const place = (point: { x: number; y: number }) => [left + point.x * width, bottom - point.y * CHART_HEIGHT] as const;
    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.setLineWidth(0.15);
    for (const { at, label } of curve.yTicks) {
      const y = bottom - at * CHART_HEIGHT;
      this.doc.line(left, y, left + width, y);
      this.text(label, left - 2, y + 1, REPORT_TYPE.caption, REPORT_THEME.inkMuted, "normal", "right");
    }
    for (const { at, label } of curve.xTicks) this.text(label, left + at * width, bottom + 4.5, REPORT_TYPE.caption, REPORT_THEME.inkMuted, "normal", "center");
    this.text(xLabel, left + width, bottom + 9, REPORT_TYPE.caption, REPORT_THEME.inkMuted, "normal", "right");

    this.doc.setDrawColor(REPORT_THEME.accent);
    this.doc.setLineWidth(0.5);
    for (let index = 1; index < curve.points.length; index += 1) {
      const [x1, y1] = place(curve.points[index - 1]!);
      const [x2, y2] = place(curve.points[index]!);
      this.doc.line(x1, y1, x2, y2);
    }
    const peak = curve.points[curve.peak]!;
    const [peakX, peakY] = place(peak);
    this.doc.setFillColor(REPORT_THEME.accent);
    this.doc.circle(peakX, peakY, 1, "F");
    this.text(peakLabel, peakX + (peak.x > 0.5 ? -2.5 : 2.5), peakY + 1, REPORT_TYPE.caption, REPORT_THEME.ink, "bold", peak.x > 0.5 ? "right" : "left");

    this.y = bottom + CHART_AXIS_SPACE + 3;
    this.text(captionLines, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
    this.y += captionLines.length * 3.5 + 6;
  }

  private subsection(title: string, table: ReportTable, options?: TableOptions): void {
    this.ensureSpace(this.tableKeepTogether(table, options) + 6);
    this.text(title, REPORT_LAYOUT.margin, this.y, 10, REPORT_THEME.ink, "bold");
    this.y += 4;
    this.table(table, options);
  }

  /** Space a table needs to stay on one page; one longer than a page starts where it is. */
  private tableKeepTogether(table: ReportTable, options: TableOptions = {}): number {
    const size = options.compact ? COMPACT_TABLE_TYPE : REPORT_TYPE.body;
    const padding = options.compact ? 3 : 4.2;
    const shares = options.columnShares ?? (table.headers.length === 2 ? KEY_VALUE_SHARES : undefined);
    const lines = (row: readonly string[]) => (shares
      ? Math.max(1, ...row.map((cell, index) => this.splitText(cell, this.contentWidth * shares[index]! - padding, size).length))
      : 1);
    const rowHeights = [table.headers, ...table.rows].map((row) => padding + lines(row) * size * 0.41);
    const footnote = table.footnote ? this.splitText(table.footnote, this.contentWidth, REPORT_TYPE.caption).length * 3.5 + 5 : 0;
    const height = rowHeights.reduce((sum, value) => sum + value, 0) + footnote;
    const page = this.pageHeight - REPORT_LAYOUT.margin - REPORT_LAYOUT.footerHeight - FOOTER_GAP;
    return height + 20 <= page ? height : 22;
  }

  private footnote(note: string | undefined): void {
    if (!note) return;
    const lines = this.splitText(note, this.contentWidth, REPORT_TYPE.caption);
    this.ensureSpace(lines.length * 3.5 + 4);
    this.text(lines, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
    this.y += lines.length * 3.5 + 5;
  }

  private table(table: ReportTable, options: TableOptions = {}): void {
    const rows = table.rows.length ? table.rows.map((row) => row.map(displayUnitText)) : [[{ content: table.emptyMessage ?? "Not available (--)", colSpan: table.headers.length }]];
    const keyValue = table.headers.length === 2;
    autoTable(this.doc, {
      startY: this.y,
      margin: { left: REPORT_LAYOUT.margin, right: REPORT_LAYOUT.margin, bottom: REPORT_LAYOUT.footerHeight + FOOTER_GAP },
      tableWidth: this.contentWidth,
      theme: "plain",
      head: [table.headers.map(displayUnitText)],
      body: rows,
      showHead: "everyPage",
      pageBreak: "auto",
      rowPageBreak: "avoid",
      styles: {
        font: this.fontFamily,
        fontStyle: "normal",
        fontSize: options.compact ? COMPACT_TABLE_TYPE : REPORT_TYPE.body,
        textColor: REPORT_THEME.ink,
        cellPadding: options.compact ? 1.5 : 2.1,
        lineColor: REPORT_THEME.hairline,
        lineWidth: { bottom: 0.15 },
        valign: "middle",
        overflow: "linebreak"
      },
      headStyles: {
        font: this.fontFamily,
        fontStyle: "bold",
        textColor: REPORT_THEME.accent,
        fillColor: REPORT_THEME.accentSoft,
        lineWidth: { bottom: 0.15 },
        lineColor: REPORT_THEME.hairline
      },
      didParseCell: (hook) => {
        if (keyValue && hook.section === "head" && hook.column.index === 1) hook.cell.styles.halign = "right";
        if (options.statusColumn === undefined || hook.section !== "body" || hook.column.index !== options.statusColumn) return;
        hook.cell.styles.textColor = STATUS_COLORS[hook.cell.text.join(" ")] ?? REPORT_THEME.ink;
        hook.cell.styles.fontStyle = "bold";
      },
      columnStyles: options.columnShares
        ? Object.fromEntries(options.columnShares.map((share, index) => [index, { cellWidth: this.contentWidth * share }]))
        : keyValue
          ? { 0: { cellWidth: this.contentWidth * KEY_VALUE_SHARES[0] }, 1: { halign: "right" } }
          : undefined
    });
    const finalY = (this.doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
    this.y = (finalY ?? this.y + 18) + 5;
    this.footnote(table.footnote);
  }

  /**
   * `fill` sizes the frame to all the space it is given (the cover's primary figure)
   * instead of the default 0.56 aspect; the capture is centred in it like a viewport.
   */
  private figure(figure: ReportFigure, maxHeight: number, options: { fill?: boolean } = {}): void {
    if (!options.fill) this.ensureSpace(Math.min(maxHeight + 18, 96));
    this.text(figure.title, REPORT_LAYOUT.margin, this.y, 10, REPORT_THEME.ink, "bold");
    this.y += 4;
    const legendWidth = 24;
    const gap = 5;
    const imageAreaWidth = this.contentWidth - legendWidth - gap;
    const captionHeight = this.splitText(figure.caption, this.contentWidth, REPORT_TYPE.caption).length * 3.5;
    const frameHeight = options.fill
      ? Math.max(35, maxHeight - 4 - 4 - captionHeight)
      : Math.max(35, Math.min(maxHeight - 14, imageAreaWidth * 0.56));
    const imageX = REPORT_LAYOUT.margin;
    const imageY = this.y;

    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.setLineWidth(0.2);
    this.doc.rect(imageX, imageY, imageAreaWidth, frameHeight);
    if (figure.png) {
      const dimensions = pngDimensions(figure.png);
      const fit = fitImage(dimensions.width, dimensions.height, imageAreaWidth - 4, frameHeight - 4);
      this.doc.addImage(
        figure.png,
        "PNG",
        imageX + (imageAreaWidth - fit.width) / 2,
        imageY + (frameHeight - fit.height) / 2,
        fit.width,
        fit.height,
        undefined,
        "FAST"
      );
    } else {
      this.doc.setFillColor("#f6f8fa");
      this.doc.rect(imageX + 0.2, imageY + 0.2, imageAreaWidth - 0.4, frameHeight - 0.4, "F");
      this.text(figure.unavailableLabel, imageX + imageAreaWidth / 2, imageY + frameHeight / 2, REPORT_TYPE.body, REPORT_THEME.inkMuted, "normal", "center");
    }

    this.legend(imageX + imageAreaWidth + gap, imageY, frameHeight, figure.legend);
    this.y += frameHeight + 4;
    const captionLines = this.splitText(figure.caption, this.contentWidth, REPORT_TYPE.caption);
    this.text(captionLines, REPORT_LAYOUT.margin, this.y, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
    this.y += captionLines.length * 3.5 + 6;
  }

  // Full-width viewer snapshot of the support/load markers on the undeformed model.
  private boundaryFigure(figure: ReportBoundaryFigure, maxHeight: number): void {
    this.ensureSpace(Math.min(maxHeight + 20, 118));
    this.text(figure.title, REPORT_LAYOUT.margin, this.y, 10, REPORT_THEME.ink, "bold");
    this.y += 4;
    // The capture is cropped to its content, so the frame tracks the image's own
    // proportions: a fixed frame would letterbox the model back down to the
    // height it had before the crop.
    const frameHeight = boundaryFrameHeight(figure.png, this.contentWidth, maxHeight);
    const imageX = REPORT_LAYOUT.margin;
    const imageY = this.y;

    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.setLineWidth(0.2);
    this.doc.rect(imageX, imageY, this.contentWidth, frameHeight);
    if (figure.png) {
      const dimensions = pngDimensions(figure.png);
      const fit = fitImage(dimensions.width, dimensions.height, this.contentWidth - 4, frameHeight - 4);
      this.doc.addImage(
        figure.png,
        "PNG",
        imageX + (this.contentWidth - fit.width) / 2,
        imageY + (frameHeight - fit.height) / 2,
        fit.width,
        fit.height,
        undefined,
        "FAST"
      );
    } else {
      this.doc.setFillColor("#f6f8fa");
      this.doc.rect(imageX + 0.2, imageY + 0.2, this.contentWidth - 0.4, frameHeight - 0.4, "F");
      this.text(figure.unavailableLabel, imageX + this.contentWidth / 2, imageY + frameHeight / 2, REPORT_TYPE.body, REPORT_THEME.inkMuted, "normal", "center");
    }
    this.y += frameHeight + 4;

    const captionLines = this.splitText(figure.caption, this.contentWidth, REPORT_TYPE.caption);
    this.ensureSpace(captionLines.length * 3.5 + 4);
    this.text(captionLines, REPORT_LAYOUT.margin, this.y + 1, REPORT_TYPE.caption, REPORT_THEME.inkMuted);
    this.y += captionLines.length * 3.5 + 7;
  }

  private legend(x: number, y: number, height: number, { colors, min, max, minName, maxName }: ReportFigure["legend"]): void {
    if (!colors.length) return;
    const barWidth = 5;
    const barHeight = Math.max(18, height - 18);
    const segmentHeight = barHeight / colors.length;
    const barY = y + 8;
    colors.forEach((color, index) => {
      this.doc.setFillColor(color);
      const fromTop = colors.length - 1 - index;
      this.doc.rect(x, barY + fromTop * segmentHeight, barWidth, segmentHeight + (fromTop < colors.length - 1 ? 0.1 : 0), "F");
    });
    this.doc.setDrawColor(REPORT_THEME.hairline);
    this.doc.rect(x, barY, barWidth, barHeight);
    this.text(max, x + barWidth + 2, barY + 2, 7.2, REPORT_THEME.ink, "bold");
    this.text(min, x + barWidth + 2, barY + barHeight, 7.2, REPORT_THEME.ink, "bold");
    if (maxName) this.text(maxName, x, y + 4, 6.8, REPORT_THEME.inkMuted);
    if (minName) this.text(minName, x, Math.min(y + height, barY + barHeight + 4), 6.8, REPORT_THEME.inkMuted);
  }

  private bullet(message: string): void {
    const lines = this.splitText(message, this.contentWidth - 7, REPORT_TYPE.body);
    const height = this.bulletHeight(message);
    this.ensureSpace(height);
    this.doc.setFillColor(REPORT_THEME.accent);
    this.doc.circle(REPORT_LAYOUT.margin + 1.2, this.y - 1, 0.7, "F");
    this.text(lines, REPORT_LAYOUT.margin + 5, this.y, REPORT_TYPE.body, REPORT_THEME.ink);
    this.y += height;
  }

  private bulletHeight(message: string): number {
    return Math.max(6, this.splitText(message, this.contentWidth - 7, REPORT_TYPE.body).length * 4.2 + 1);
  }

  private callout(message: string): void {
    const lines = this.splitText(message, this.contentWidth - 8, REPORT_TYPE.body, "bold");
    const height = 5.6 + lines.length * 4.4;
    this.doc.setFillColor(REPORT_THEME.warningSoft);
    this.doc.setDrawColor(REPORT_THEME.warning);
    this.doc.setLineWidth(0.35);
    this.doc.roundedRect(REPORT_LAYOUT.margin, this.y, this.contentWidth, height, 1.5, 1.5, "FD");
    this.text(lines, REPORT_LAYOUT.margin + 4, this.y + 6.2, REPORT_TYPE.body, REPORT_THEME.warning, "bold");
    this.y += height + 5;
  }

  private ensureSpace(requiredHeight: number): void {
    if (this.y + requiredHeight <= this.pageHeight - REPORT_LAYOUT.footerHeight - FOOTER_GAP) return;
    this.addPage();
  }

  private addPage(): void {
    this.doc.addPage(this.data.pageFormat, "portrait");
    this.y = REPORT_LAYOUT.margin;
  }

  private splitText(value: string, width: number, size: number, weight: "normal" | "bold" = "normal"): string[] {
    this.doc.setFont(this.fontFamily, weight);
    this.doc.setFontSize(size);
    return this.doc.splitTextToSize(displayUnitText(value), width) as string[];
  }

  private text(
    value: string | string[],
    x: number,
    y: number,
    size: number,
    color: string,
    weight: "normal" | "bold" = "normal",
    align: "left" | "center" | "right" = "left"
  ): void {
    this.doc.setFont(this.fontFamily, weight);
    this.doc.setFontSize(size);
    this.doc.setTextColor(color);
    this.doc.text(typeof value === "string" ? displayUnitText(value) : value, x, y, { align });
  }
}

async function registerReportFonts(doc: jsPDF): Promise<string> {
  try {
    fontAssetsPromise ??= Promise.all([fetchAssetBase64(regularFontUrl), fetchAssetBase64(semiBoldFontUrl)])
      .then(([regular, semiBold]) => ({ regular, semiBold }))
      .catch(() => null);
    const fonts = await fontAssetsPromise;
    if (!fonts) return BUILTIN_FONT;
    doc.addFileToVFS("IBMPlexSans-Regular.ttf", fonts.regular);
    doc.addFont("IBMPlexSans-Regular.ttf", FONT_FAMILY, "normal");
    doc.addFileToVFS("IBMPlexSans-SemiBold.ttf", fonts.semiBold);
    doc.addFont("IBMPlexSans-SemiBold.ttf", FONT_FAMILY, "bold");
    return FONT_FAMILY;
  } catch {
    return BUILTIN_FONT;
  }
}

async function loadLogo(): Promise<string | null> {
  logoAssetPromise ??= fetchAssetBase64("/openfea-logo.png")
    .then((base64) => `data:image/png;base64,${base64}`)
    .catch(() => null);
  return logoAssetPromise;
}

async function fetchAssetBase64(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load report asset: ${url}`);
  return bytesToBase64(new Uint8Array(await response.arrayBuffer()));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function pngDimensions(dataUri: string): { width: number; height: number } {
  try {
    const base64 = dataUri.split(",", 2)[1];
    if (!base64) throw new Error("Missing PNG data");
    const header = atob(base64.slice(0, 40));
    const width = readUint32(header, 16);
    const height = readUint32(header, 20);
    if (width > 0 && height > 0) return { width, height };
  } catch {
    // A malformed capture is handled by jsPDF; this fallback keeps layout deterministic.
  }
  return { width: 1600, height: 900 };
}

function readUint32(binary: string, offset: number): number {
  return (((binary.charCodeAt(offset) << 24) >>> 0) +
    (binary.charCodeAt(offset + 1) << 16) +
    (binary.charCodeAt(offset + 2) << 8) +
    binary.charCodeAt(offset + 3)) >>> 0;
}

const BOUNDARY_FRAME_MIN_HEIGHT = 45;

// Height that lets a content-cropped capture span the full content width, capped
// so the figure still leaves room for its key and the supports/loads tables.
export function boundaryFrameHeight(png: string | undefined, contentWidth: number, maxHeight: number): number {
  const cap = Math.max(BOUNDARY_FRAME_MIN_HEIGHT, maxHeight - 12);
  if (!png) return Math.min(cap, contentWidth * 0.56);
  const { width, height } = pngDimensions(png);
  const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  return Math.round(clampNumber((contentWidth - 4) / aspect, BOUNDARY_FRAME_MIN_HEIGHT, cap) * 10) / 10;
}

function clampNumber(value: number, minValue: number, maxValue: number): number {
  return Math.max(minValue, Math.min(maxValue, value));
}

function fitImage(pixelWidth: number, pixelHeight: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const naturalWidth = pixelWidth / 150 * 25.4;
  const naturalHeight = pixelHeight / 150 * 25.4;
  const scale = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight);
  return {
    width: Math.max(0.2, naturalWidth * scale),
    height: Math.max(0.2, naturalHeight * scale)
  };
}
