import { jsPDF } from "jspdf";
import { __createTable, __drawTable, type UserOptions } from "jspdf-autotable";
import regularFontUrl from "./fonts/Archivo-Regular.ttf?url";
import semiBoldFontUrl from "./fonts/Archivo-SemiBold.ttf?url";
import widerRegularFontUrl from "./fonts/IBMPlexSans-Regular.ttf?url";
import widerSemiBoldFontUrl from "./fonts/IBMPlexSans-SemiBold.ttf?url";
import { statementText } from "../state/answerStrip";
import { TRUST_LABELS } from "../state/trust";
import { GOAL_STATE_WORDS } from "../state/answerWords";
import { lowerFirst } from "../textCase";
import { displayUnitText } from "../unitDisplay";
import { placeOfAsked } from "../valueCurve";
import type { ReportChart, ReportData, ReportFigure, ReportRow, ReportTable } from "./reportTypes";
import { REPORT_GAUGE_SIDES, REPORT_LAYOUT, REPORT_THEME, REPORT_TYPE } from "./reportTheme";

const FONT_FAMILY = "Archivo";
/** Has the Greek and Cyrillic letters that Archivo lacks. jsPDF leaves out a letter that its font does not have. */
const WIDER_FONT_FAMILY = "IBMPlexSans";
const BUILTIN_FONT = "helvetica";
/** Of a line, by its type size in points. */
const LINE_HEIGHT = 0.43;
const LEGEND_WIDTH = 32;
const UNAVAILABLE_HEIGHT = 20;
/** The first picture takes all the room that is left on page one, from this height on. */
const FIRST_PICTURE_MIN_HEIGHT = 65;
/** The others take the room that is left on their page, between these two: smaller, their labels cannot be read. */
const PICTURE_MIN_HEIGHT = 80;
const PICTURE_MAX_HEIGHT = 85;
const PICTURE_DPI = 165;
/** Tables up to this height stay on one page. */
const SHORT_TABLE = 60;
/** This many rows of a table that goes on on the next page stand there at least. */
const LAST_ROWS = 3;
const CELL_GAP = 3;
/** The corners of a card in the app, 14 px at the size of print. */
const CARD_RADIUS = 3.5;
const CARD_PADDING = 4.5;
/** The gauge at the right of the answer. */
const GAUGE = { width: 44, gap: 7, height: 17, bar: 1.3, dot: 1.7 };
const HEADING_HEIGHT = 9;
const SUBHEADING_HEIGHT = 6;
/** Plot area of a curve, the room its value labels take on the left and its frequency labels below. */
const CHART_HEIGHT = 52;
const CHART_LABEL_WIDTH = 14;
const CHART_AXIS_SPACE = 11;
/** Closer together than this, dots hide the line. */
const DOT_GAP = 2;

const heightOfRows = (rows: ReadonlyArray<{ height: number }>) => rows.reduce((sum, row) => sum + row.height, 0);

type SignName = NonNullable<ReportData["statement"]["sign"]>;

const SIGN_COLORS: Partial<Record<SignName, string>> = { met: REPORT_THEME.success, probable: REPORT_THEME.success, undecided: REPORT_THEME.warning, missed: REPORT_THEME.past };

const STATE_COLORS: Record<string, string> = {
  [GOAL_STATE_WORDS.met]: REPORT_THEME.success,
  [GOAL_STATE_WORDS.open]: REPORT_THEME.warning,
  [GOAL_STATE_WORDS.missed]: REPORT_THEME.past,
  [TRUST_LABELS.check]: REPORT_THEME.warning,
  [TRUST_LABELS.assumed]: REPORT_THEME.warning,
  [TRUST_LABELS.concern]: REPORT_THEME.error
};

/** The line under the first picture has these. */
const ON_PAGE_ONE = ["Nodes", "Elements", "Element type", "Solver", "Solved on"];

const FONT_FILES = [
  { family: FONT_FAMILY, style: "normal", url: regularFontUrl },
  { family: FONT_FAMILY, style: "bold", url: semiBoldFontUrl },
  { family: WIDER_FONT_FAMILY, style: "normal", url: widerRegularFontUrl },
  { family: WIDER_FONT_FAMILY, style: "bold", url: widerSemiBoldFontUrl }
] as const;

let fontAssetsPromise: Promise<string[] | null> | null = null;

export async function renderReportPdf(data: ReportData): Promise<Blob> {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: data.pageFormat,
    compress: true,
    putOnlyUsedFonts: true
  });
  doc.setDocumentProperties({ title: `${data.projectName}, ${data.studyName}`, subject: data.title, author: "OpenFEA", creator: "OpenFEA" });
  doc.setLanguage("en");
  const report = new PdfReport(doc, data, await registerReportFonts(doc));

  report.answer();
  report.results();
  report.setup();
  report.checks();
  report.drawFooters();

  return new Blob([doc.output("arraybuffer")], { type: "application/pdf" });
}

interface TableOptions {
  /** Shares of the page width; the text decides where they are missing. */
  columns?: readonly number[];
  /** The column with a state, printed bold and in its color. */
  stateColumn?: number;
  hasHead?: boolean;
  /** It starts a page rather than being split, as long as one page can hold it. */
  isWhole?: boolean;
}

/** Rows of a label and its value, without a head. */
function keyValues(rows: readonly ReportRow[], footnote?: string): ReportTable {
  return { headers: [], rows: rows.map(({ label, value }) => [label, value]), footnote };
}

/** The narrow space that French puts between thousands is not in Archivo, and would take each such number out of it. */
const printed = (text: string) => displayUnitText(text).replaceAll("\u202f", "\u00a0");

/** A value keeps its unit on its line. */
const cellText = (text: string) => printed(text).replace(/^(\S*\d) (\S+)$/, "$1\u00a0$2");

class PdfReport {
  private y: number = REPORT_LAYOUT.margin;
  private figures = 0;
  private readonly pageWidth: number;
  private readonly pageBottom: number;
  private readonly contentWidth: number;
  private readonly letters: Record<number, number>;

  constructor(
    private readonly doc: jsPDF,
    private readonly data: ReportData,
    private readonly fontFamily: string
  ) {
    this.pageWidth = doc.internal.pageSize.getWidth();
    this.pageBottom = doc.internal.pageSize.getHeight() - REPORT_LAYOUT.footerHeight - 4;
    this.contentWidth = this.pageWidth - REPORT_LAYOUT.margin * 2;
    this.letters = lettersOf(doc, fontFamily);
  }

  /** The first page: the answer, what stands behind it, and the picture that shows it. */
  answer(): void {
    const { projectName, studyName, title, reportDate, statement, provenanceTier, provenanceLabel, goals, points, figures, computed } = this.data;
    this.y += 4;
    this.paragraph(projectName, { size: REPORT_TYPE.title, weight: "bold" });
    // A study that nobody named has the name of its analysis, which the title says as well.
    const isNamed = !title.toLowerCase().startsWith(studyName.toLowerCase());
    this.paragraph([...(isNamed ? [studyName] : []), title, reportDate].join(" · "), { color: REPORT_THEME.muted });
    this.y += 4;
    this.answerCard(statement.reasons, provenanceTier === "production_fea" ? undefined : provenanceLabel);
    if (goals) this.table(goals, { columns: goals.headers.length === 5 ? [0.24, 0.13, 0.2, 0.31, 0.12] : [0.25, 0.12, 0.51, 0.12], stateColumn: goals.headers.length - 1 });
    for (const { title: name, state, notes } of points) {
      this.paragraph(`${name}: ${lowerFirst(state)}`, { weight: "bold" });
      for (const note of notes) this.paragraph(note);
      this.y += 1.5;
    }
    this.y += 1.5;
    const line = this.lines(computed, this.contentWidth, REPORT_TYPE.caption);
    if (figures[0]) this.figure(figures[0], [FIRST_PICTURE_MIN_HEIGHT, Infinity], this.heightOf(line, REPORT_TYPE.caption));
    this.paragraph(computed, { size: REPORT_TYPE.caption });
  }

  results(): void {
    const { cases, figures, charts, results, resultParts, analysisTables } = this.data;
    if (cases) this.section("Load cases compared", cases, { columns: cases.headers.length === 6 ? [0.24, 0.2, 0.15, 0.16, 0.16, 0.09] : [0.26, 0.25, 0.17, 0.16, 0.16], stateColumn: cases.headers.length === 6 ? 5 : undefined });
    if (results.length) this.section("Results", keyValues(results));
    else this.heading("Results", SHORT_TABLE);
    for (const { title, rows, note } of resultParts) this.subsection(title, keyValues(rows, note));
    for (const figure of figures.slice(1)) this.figure(figure);
    for (const chart of charts) this.chart(chart);
    for (const { title, table, stateColumn, wide } of analysisTables) {
      const columns = wide && table.headers.map((_, column) => (column === wide.column ? wide.share : (1 - wide.share) / (table.headers.length - 1)));
      this.subsection(title, table, { stateColumn, columns, isWhole: true });
    }
  }

  setup(): void {
    const { boundaryFigure, supports, loads, geometry, geometryFiles, materials, manufacturing } = this.data;
    const picture = { ...boundaryFigure, caption: `${boundaryFigure.title}. ${boundaryFigure.caption}` };
    const height = this.captionHeight(picture) + pictureHeight(picture.png, this.contentWidth, PICTURE_MIN_HEIGHT);
    // Without room for the picture, the tables fill the page and it follows them.
    const tableHeight = this.keepTogether(supports) + SUBHEADING_HEIGHT;
    const isPictureFirst = this.fits(HEADING_HEIGHT + height) || !this.fits(HEADING_HEIGHT + tableHeight);
    this.heading("How it is held and loaded", isPictureFirst ? height : tableHeight);
    if (isPictureFirst) this.figure(picture);
    this.subsection(supports.title, supports);
    this.subsection(loads.title, loads, { columns: loads.headers.length === 6 ? [0.07, 0.25, 0.12, 0.14, 0.19, 0.23] : [0.08, 0.24, 0.16, 0.22, 0.3] });
    if (!isPictureFirst) this.figure(picture);
    this.section("Part and material", keyValues(geometry));
    this.subsection("Part files", geometryFiles);
    this.subsection("Material", materials);
    this.subsection("Manufacturing", manufacturing);
  }

  checks(): void {
    const { meshConvergence, trust, trustOf, resultQuality, solver, mesh, meshQuality, diagnostics } = this.data;
    if (meshConvergence) this.section("Check with finer meshes", meshConvergence);
    this.section(`Can it be trusted? ${trust}`, resultQuality, { columns: [0.19, 0.2, 0.1, 0.51], stateColumn: 2 }, trustOf);
    this.section("How it was computed", keyValues([
      ...[...solver, ...mesh].filter(({ label }) => !ON_PAGE_ONE.includes(label)),
      ...(diagnostics.length ? [] : [{ label: "Solver warnings", value: "None for this result" }])
    ]));
    if (meshQuality) this.subsection("Mesh quality", keyValues(meshQuality));
    if (!diagnostics.length) return;
    this.heading("Warnings", this.heightOf(this.lines(diagnostics[0]!), REPORT_TYPE.body));
    for (const warning of diagnostics) this.paragraph(warning);
  }

  drawFooters(): void {
    const pageCount = this.doc.getNumberOfPages();
    const right = this.pageWidth - REPORT_LAYOUT.margin;
    for (let page = 1; page <= pageCount; page += 1) {
      this.doc.setPage(page);
      const top = this.doc.internal.pageSize.getHeight() - REPORT_LAYOUT.footerHeight;
      this.rule(top, 0.15);
      this.text("Generated by OpenFEA - fea.esau.app", REPORT_LAYOUT.margin, top + 4, REPORT_TYPE.caption, REPORT_THEME.muted);
      this.text(`Page ${page} of ${pageCount}`, right, top + 4, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", "right");
      this.text(this.lines(this.data.footerDisclaimer, this.contentWidth, REPORT_TYPE.caption), REPORT_LAYOUT.margin, top + 7.5, REPORT_TYPE.caption, REPORT_THEME.muted);
    }
  }

  /** The sentence of the strip above the part behind its sign, and what stands behind it, on a card as in the app. */
  private answerCard(reasons: readonly string[], provenance: string | undefined): void {
    const { sign } = this.data.statement;
    const color = sign && SIGN_COLORS[sign];
    const { gauge } = this.data.statement;
    const inside = this.contentWidth - CARD_PADDING * 2 - (gauge ? GAUGE.width + GAUGE.gap : 0);
    const indent = color ? 6 : 0;
    const text = statementText(this.data.statement);
    const linesAt = (width: number) => this.lines(text, width - indent, REPORT_TYPE.heading, "bold");
    // Lines of about equal length, so no number stands alone on the last one.
    let width = inside;
    while (width > inside / 2 && linesAt(width - 2).length === linesAt(inside).length) width -= 2;
    const parts: Array<{ lines: string[]; size: number; weight: "normal" | "bold"; color: string; indent: number }> = [
      { lines: linesAt(width), size: REPORT_TYPE.heading, weight: "bold", color: REPORT_THEME.ink, indent },
      ...(provenance ? [{ lines: this.lines(provenance, inside, REPORT_TYPE.body, "bold"), size: REPORT_TYPE.body, weight: "bold" as const, color: REPORT_THEME.ink, indent: 0 }] : []),
      ...reasons.map((reason) => ({ lines: this.lines(reason, inside), size: REPORT_TYPE.body, weight: "normal" as const, color: REPORT_THEME.muted, indent: 0 }))
    ];
    const height = Math.max(
      parts.reduce((sum, part) => sum + this.heightOf(part.lines, part.size), CARD_PADDING * 2 + (parts.length > 1 ? 1 : 0)),
      gauge ? GAUGE.height + CARD_PADDING * 2 : 0
    );
    this.ensureSpace(height);
    this.doc.setFillColor(REPORT_THEME.card);
    this.doc.roundedRect(REPORT_LAYOUT.margin, this.y, this.contentWidth, height, CARD_RADIUS, CARD_RADIUS, "F");
    const bottom = this.y + height;
    this.y += CARD_PADDING;
    if (gauge) this.gauge(gauge, this.pageWidth - REPORT_LAYOUT.margin - CARD_PADDING - GAUGE.width, this.y, color ?? REPORT_THEME.ink);
    const x = REPORT_LAYOUT.margin + CARD_PADDING;
    if (color) this.sign(sign, x, this.y + 0.8, color);
    for (const [index, part] of parts.entries()) {
      this.text(part.lines, x + part.indent, this.y + part.size * 0.36, part.size, part.color, part.weight);
      this.y += this.heightOf(part.lines, part.size) + (index === 0 ? 1 : 0);
    }
    this.y = bottom + 4;
  }

  /** The gauge of the app laid flat: missed at the left, met at the right, the goal in the middle. Hollow until it is settled. */
  private gauge({ found, caption, asked, position, isSettled }: NonNullable<ReportData["statement"]["gauge"]>, x: number, y: number, color: string): void {
    const middle = x + GAUGE.width / 2;
    const [barY, half] = [y + 9.2, GAUGE.width / 2 - 0.6];
    this.text(displayUnitText(found), middle, y + 5, REPORT_TYPE.title, isSettled ? color : REPORT_THEME.ink, "bold", "center");
    this.doc.setFillColor(REPORT_GAUGE_SIDES.missed);
    this.doc.rect(x, barY, half, GAUGE.bar, "F");
    this.doc.setFillColor(REPORT_GAUGE_SIDES.met);
    this.doc.rect(middle + 0.6, barY, half, GAUGE.bar, "F");
    this.doc.setFillColor(REPORT_THEME.ink);
    this.doc.rect(middle - 0.2, barY - 1.1, 0.4, GAUGE.bar + 2.2, "F");
    const at = x + GAUGE.dot + position * (GAUGE.width - 2 * GAUGE.dot);
    this.doc.setDrawColor(isSettled ? color : REPORT_THEME.ink);
    this.doc.setFillColor(isSettled ? color : "#ffffff");
    this.doc.setLineWidth(0.6);
    this.doc.circle(at, barY + GAUGE.bar / 2, GAUGE.dot - 0.3, "FD");
    this.text(this.lines(`${caption}, ${displayUnitText(asked)}`, GAUGE.width, REPORT_TYPE.caption).slice(0, 2), middle, y + 15.4, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", "center");
  }

  /** The signs of the strip, 3.6 mm wide. Each has its own shape, so none needs its color. */
  private sign(sign: SignName, x: number, y: number, color: string): void {
    this.doc.setDrawColor(color);
    this.doc.setFillColor(color);
    this.doc.setLineWidth(0.6);
    if (sign === "met") this.doc.lines([[1.2, 1.2], [2.4, -2.8]], x, y + 2);
    if (sign === "missed") {
      this.doc.line(x + 0.2, y + 0.2, x + 3.4, y + 3.4);
      this.doc.line(x + 3.4, y + 0.2, x + 0.2, y + 3.4);
    }
    if (sign === "probable") for (const top of [1, 2.6]) this.doc.lines([[1.2, -1.5, 2.4, 1.5, 3.6, 0]], x, y + top);
    if (sign === "undecided") {
      this.doc.circle(x + 1.8, y + 1.8, 1.7, "S");
      // The right half, as two quarter arcs.
      this.doc.lines([[0.94, 0, 1.7, 0.76, 1.7, 1.7], [0, 0.94, -0.76, 1.7, -1.7, 1.7]], x + 1.8, y + 0.1, [1, 1], "F", true);
    }
  }

  private section(title: string, table: ReportTable, options?: TableOptions, lead?: string): void {
    const leadHeight = lead ? this.heightOf(this.lines(lead), REPORT_TYPE.body) : 0;
    this.heading(title, leadHeight + this.keepTogether(table, options));
    if (lead) this.paragraph(lead, { color: REPORT_THEME.muted });
    this.table(table, options);
  }

  private subsection(title: string, table: ReportTable, options?: TableOptions): void {
    this.ensureSpace(this.keepTogether(table, options) + SUBHEADING_HEIGHT);
    this.text(title, REPORT_LAYOUT.margin, this.y + 3, REPORT_TYPE.body, REPORT_THEME.ink, "bold");
    this.y += 4.5;
    this.table(table, options);
  }

  /** Stands with the first `content` millimetres of what follows it. */
  private heading(title: string, content: number): void {
    this.y += 3;
    this.ensureSpace(content + HEADING_HEIGHT);
    this.text(title, REPORT_LAYOUT.margin, this.y + 4, REPORT_TYPE.heading, REPORT_THEME.ink, "bold");
    this.y += 6.5;
  }

  /** What of a table has to stay on one page: all of a short one, or its head and first rows. */
  private keepTogether(table: ReportTable, options?: TableOptions): number {
    const { head, body, foot } = this.createTable(table, options);
    const whole = heightOfRows([...head, ...body, ...foot]);
    const longest = options?.isWhole ? this.pageBottom - REPORT_LAYOUT.margin - SUBHEADING_HEIGHT : SHORT_TABLE;
    return whole <= longest ? whole : heightOfRows([...head, ...body.slice(0, table.groups?.[0] ?? 3)]);
  }

  private createTable(table: ReportTable, { columns, stateColumn, hasHead = true }: TableOptions = {}) {
    const { headers, rows, emptyMessage, mainRow, footnote } = table;
    const isKeyValue = headers.length === 0;
    const shares = columns ?? (isKeyValue ? [0.42, 0.58] : undefined);
    const columnStyles = shares
      ? shares.map((share) => ({ cellWidth: this.contentWidth * share }))
      : this.wordWidths(table).map((minCellWidth) => ({ minCellWidth }));
    const options: UserOptions = {
      startY: this.y,
      margin: { left: REPORT_LAYOUT.margin, right: REPORT_LAYOUT.margin, top: REPORT_LAYOUT.margin, bottom: this.doc.internal.pageSize.getHeight() - this.pageBottom },
      tableWidth: this.contentWidth,
      theme: "plain",
      ...(isKeyValue ? {} : { head: [headers.map(printed)] }),
      body: rows.length ? rows.map((row) => row.map(cellText)) : [[{ content: emptyMessage ?? "Not available (--)", colSpan: headers.length || 2 }]],
      // As a part of the table, the note stays with its last row.
      ...(footnote ? { foot: [[{ content: printed(footnote), colSpan: headers.length || 2 }]] } : {}),
      showHead: hasHead ? "everyPage" : "never",
      showFoot: "lastPage",
      rowPageBreak: "avoid",
      styles: {
        font: this.fontFamily,
        fontStyle: "normal",
        fontSize: REPORT_TYPE.body,
        textColor: REPORT_THEME.ink,
        cellPadding: { top: 1, bottom: 1, left: 0, right: CELL_GAP },
        lineColor: REPORT_THEME.line,
        lineWidth: { bottom: 0.1 },
        valign: "top",
        overflow: "linebreak"
      },
      headStyles: { fontStyle: "bold", valign: "bottom", lineColor: REPORT_THEME.ink, lineWidth: { bottom: 0.3 } },
      footStyles: { fontStyle: "normal", fontSize: REPORT_TYPE.caption, textColor: REPORT_THEME.muted, lineWidth: 0 },
      didParseCell: ({ section, row, column, cell }) => {
        cell.styles.font = this.fontFor(cell.text.join(" "));
        if (section !== "body") return;
        if (isKeyValue && column.index === 0) cell.styles.textColor = REPORT_THEME.muted;
        if (row.index === mainRow) cell.styles.fontStyle = "bold";
        if (rows.length === 0 || column.index !== stateColumn) return;
        cell.styles.textColor = STATE_COLORS[cell.text.join(" ")] ?? REPORT_THEME.ink;
        cell.styles.fontStyle = "bold";
      },
      columnStyles: Object.fromEntries(columnStyles.entries())
    };
    return __createTable(this.doc, options);
  }

  /** What each column needs so that no word is broken, except one in a row that is wider than an equal share of the page. */
  private wordWidths({ headers, rows }: ReportTable): number[] {
    const longest = (text = "") => {
      const words = cellText(text);
      this.setFont(words, REPORT_TYPE.body, "bold");
      return Math.max(...words.split(/[^\S\u00a0]+/).map((word) => this.doc.getTextWidth(word))) + CELL_GAP + 0.1;
    };
    const share = this.contentWidth / headers.length;
    return headers.map((head, column) => Math.max(longest(head), Math.min(share, Math.max(0, ...rows.map((row) => longest(row[column]))))));
  }

  private table(table: ReportTable, options?: TableOptions): void {
    const { rows, footnote, mainRow } = table;
    const { head, body, foot, columns } = this.createTable(table, options);
    const goesOn = rows.length > 2 * LAST_ROWS && !this.fits(heightOfRows([...head, ...body, ...foot]));
    const groups = table.groups ?? (goesOn ? [rows.length - LAST_ROWS, LAST_ROWS] : [rows.length]);
    // All groups in the columns that fit the whole table.
    const shares = groups.length > 1 ? { columns: columns.map(({ width }) => width / this.contentWidth) } : {};
    let start = 0;
    for (const [index, length] of groups.entries()) {
      const isLast = index === groups.length - 1;
      const part = { ...table, rows: rows.slice(start, start + length), mainRow: mainRow === undefined ? undefined : mainRow - start, footnote: isLast ? footnote : undefined };
      if (index > 0) this.ensureSpace(this.keepTogether(part, { ...options, ...shares, hasHead: false }));
      const created = this.createTable(part, { ...options, ...shares, hasHead: index === 0 || this.y === REPORT_LAYOUT.margin });
      __drawTable(this.doc, created);
      this.y = created.finalY! + (isLast ? 4 : 0);
      start += length;
    }
  }

  /** With the gaps around it. */
  private captionHeight({ caption }: Pick<ReportFigure, "caption">): number {
    return this.heightOf(this.lines(`Figure 0. ${caption}`, this.contentWidth, REPORT_TYPE.caption), REPORT_TYPE.caption) + 5;
  }

  /** A picture with its color scale and a numbered caption, all on one page with the `below` millimetres under them. */
  private figure({ png, unavailableLabel, legend, caption }: Omit<ReportFigure, "title" | "legend"> & Partial<Pick<ReportFigure, "legend">>, [minHeight, maxHeight] = [PICTURE_MIN_HEIGHT, PICTURE_MAX_HEIGHT], below = 0): void {
    this.figures += 1;
    const width = this.contentWidth - (legend?.colors.length ? LEGEND_WIDTH : 0);
    const label = `Figure ${this.figures}. ${caption}`;
    const around = this.captionHeight({ caption }) + below;
    this.ensureSpace(around + Math.min(minHeight, pictureHeight(png, width, maxHeight)));
    const height = pictureHeight(png, width, Math.min(maxHeight, this.pageBottom - this.y - around));
    if (png) {
      const pixels = pngDimensions(png);
      const fit = fitImage(pixels.width, pixels.height, width, height);
      this.doc.addImage(png, "PNG", REPORT_LAYOUT.margin + (width - fit.width) / 2, this.y, fit.width, fit.height, undefined, "FAST");
    } else {
      this.doc.setDrawColor(REPORT_THEME.line);
      this.doc.setLineWidth(0.15);
      this.doc.rect(REPORT_LAYOUT.margin, this.y, width, height);
      this.text(unavailableLabel, REPORT_LAYOUT.margin + width / 2, this.y + height / 2 + 1, REPORT_TYPE.body, REPORT_THEME.muted, "normal", "center");
    }
    if (legend) this.legend(this.pageWidth - REPORT_LAYOUT.margin - LEGEND_WIDTH + 4, this.y, height, legend);
    this.y += height + 2;
    this.paragraph(label, { size: REPORT_TYPE.caption, color: REPORT_THEME.muted });
    this.y += 3;
  }

  private legend(x: number, y: number, height: number, { colors, min, max, minName, maxName }: ReportFigure["legend"]): void {
    if (!colors.length) return;
    const barWidth = 5;
    const top = y + 5;
    const barHeight = Math.min(70, height - 10);
    const segment = barHeight / colors.length;
    colors.forEach((color, index) => {
      this.doc.setFillColor(color);
      const fromTop = colors.length - 1 - index;
      this.doc.rect(x, top + fromTop * segment, barWidth, segment + (fromTop < colors.length - 1 ? 0.1 : 0), "F");
    });
    this.doc.setDrawColor(REPORT_THEME.muted);
    this.doc.setLineWidth(0.1);
    this.doc.rect(x, top, barWidth, barHeight);
    this.text(max, x + barWidth + 1.5, top + 2.6, REPORT_TYPE.caption, REPORT_THEME.ink, "bold");
    this.text(min, x + barWidth + 1.5, top + barHeight, REPORT_TYPE.caption, REPORT_THEME.ink, "bold");
    if (maxName) this.text(maxName, x, top - 1.5, REPORT_TYPE.caption, REPORT_THEME.muted);
    if (minName) this.text(minName, x, top + barHeight + 3.5, REPORT_TYPE.caption, REPORT_THEME.muted);
  }

  /** One curve on plain axes: grid lines at the value ticks, what is asked as a dashed line, and the point that matters named. */
  private chart({ title, curve, xLabel, yLabel, point, asked, hasDots = false, caption }: ReportChart): void {
    this.figures += 1;
    const label = `Figure ${this.figures}. ${title}. ${caption}${asked && curve.asked === undefined ? ` Asked: ${asked}, off this scale.` : ""}`;
    this.ensureSpace(CHART_HEIGHT + CHART_AXIS_SPACE + this.heightOf(this.lines(label, this.contentWidth, REPORT_TYPE.caption), REPORT_TYPE.caption) + 10);
    this.text(yLabel, REPORT_LAYOUT.margin, this.y + 3, REPORT_TYPE.caption, REPORT_THEME.muted);
    this.y += 6;

    const left = REPORT_LAYOUT.margin + CHART_LABEL_WIDTH;
    const width = this.contentWidth - CHART_LABEL_WIDTH;
    const bottom = this.y + CHART_HEIGHT;
    const place = (at: { x: number; y: number }) => [left + at.x * width, bottom - at.y * CHART_HEIGHT] as const;
    this.doc.setDrawColor(REPORT_THEME.line);
    this.doc.setLineWidth(0.1);
    for (const { at, label: value } of curve.yTicks) {
      const y = bottom - at * CHART_HEIGHT;
      this.doc.line(left, y, left + width, y);
      this.text(value, left - 2, y + 1, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", "right");
    }
    for (const { at, label: value } of curve.xTicks) this.text(value, left + at * width, bottom + 4.5, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", "center");
    this.text(xLabel, left + width, bottom + 9, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", "right");

    const marked = curve.points[point.index]!;
    // Over the point it is clear of a curve that rises to it, under it of one that falls.
    const isLow = curve.points.some((item) => item.y > marked.y + 0.02) && !curve.points.some((item) => item.y < marked.y - 0.02);
    // Past the dashed line, where that would run through it.
    const line = curve.asked !== undefined && !curve.isAskedAlong ? bottom - curve.asked * CHART_HEIGHT : undefined;
    const own = place(marked)[1] + (isLow ? 4.2 : -2);
    const labelY = line !== undefined && line > own - 3.4 && line < own + 1.2 ? line + (isLow ? 3.6 : -1.6) : own;
    const labelX = place(marked)[0] + (marked.x > 0.5 ? 0 : -1);
    if (asked) {
      const y = (bottom - labelY + 1) / CHART_HEIGHT;
      const wide = this.widthOf(point.label, REPORT_TYPE.caption, "bold") / width;
      this.askedLine(curve, asked, left, width, bottom, [{ x: marked.x, y }, { x: marked.x + (marked.x > 0.5 ? -wide : wide), y }]);
    }

    this.doc.setDrawColor(REPORT_THEME.ink);
    this.doc.setFillColor(REPORT_THEME.ink);
    this.doc.setLineWidth(0.4);
    for (const [index, item] of curve.points.entries()) {
      if (item.isCut) continue;
      const before = curve.points[index - 1];
      if (before && !before.isCut) this.doc.line(...place(before), ...place(item));
      if (hasDots && curve.points.length * DOT_GAP <= width) this.doc.circle(...place(item), 0.6, "F");
    }
    const [x, y] = place(marked);
    this.doc.circle(x, y, 1, "F");
    this.text(point.label, labelX, labelY, REPORT_TYPE.caption, REPORT_THEME.ink, "bold", marked.x > 0.5 ? "right" : "left");

    this.y = bottom + CHART_AXIS_SPACE;
    this.paragraph(label, { size: REPORT_TYPE.caption, color: REPORT_THEME.muted });
    this.y += 3;
  }

  private askedLine(curve: ReportChart["curve"], asked: string, left: number, width: number, bottom: number, label: ReportChart["curve"]["points"]): void {
    const { asked: at, isAskedAlong } = curve;
    if (at === undefined) return;
    this.doc.setDrawColor(REPORT_THEME.muted);
    this.doc.setLineWidth(0.3);
    this.doc.setLineDashPattern([1.5, 1], 0);
    const [x, y] = [left + at * width, bottom - at * CHART_HEIGHT];
    if (isAskedAlong) this.doc.line(x, bottom - CHART_HEIGHT, x, bottom);
    else this.doc.line(left, y, left + width, y);
    this.doc.setLineDashPattern([], 0);
    const words = `Asked: ${asked}`;
    const { startsHere, isAbove } = placeOfAsked(curve, (this.widthOf(words, REPORT_TYPE.caption) + 3) / width, 5 / CHART_HEIGHT, label);
    const [textX, textY] = isAskedAlong
      ? [x + (startsHere ? 1.5 : -1.5), isAbove ? bottom - CHART_HEIGHT + 3.6 : bottom - 2]
      : [startsHere ? left + 1.5 : left + width, y + (isAbove ? -1.4 : 3.6)];
    this.text(words, textX, textY, REPORT_TYPE.caption, REPORT_THEME.muted, "normal", startsHere ? "left" : "right");
  }

  /** Lines of text from `y` on. It moves to the next page whole. */
  private paragraph(value: string, { size = REPORT_TYPE.body, color = REPORT_THEME.ink, weight = "normal", indent = 0, width = this.contentWidth }: { size?: number; color?: string; weight?: "normal" | "bold"; indent?: number; width?: number } = {}): void {
    const lines = this.lines(value, width - indent, size, weight);
    this.ensureSpace(this.heightOf(lines, size));
    this.text(lines, REPORT_LAYOUT.margin + indent, this.y + size * 0.36, size, color, weight);
    this.y += this.heightOf(lines, size);
  }

  /** One font for the whole text, so that no word changes its look halfway. */
  private fontFor(text: string): string {
    if (this.fontFamily !== FONT_FAMILY) return this.fontFamily;
    return [...text].some((letter) => letter > "~" && !this.letters[letter.codePointAt(0)!]) ? WIDER_FONT_FAMILY : FONT_FAMILY;
  }

  private setFont(text: string, size: number, weight: "normal" | "bold"): void {
    this.doc.setFont(this.fontFor(text), weight);
    this.doc.setFontSize(size);
  }

  private widthOf(text: string, size: number, weight: "normal" | "bold" = "normal"): number {
    this.setFont(text, size, weight);
    return this.doc.getTextWidth(text);
  }

  private heightOf(lines: readonly string[], size: number): number {
    return lines.length * size * LINE_HEIGHT + 0.8;
  }

  private fits(height: number): boolean {
    return this.y + height <= this.pageBottom;
  }

  private ensureSpace(requiredHeight: number): void {
    if (this.fits(requiredHeight)) return;
    this.doc.addPage(this.data.pageFormat, "portrait");
    this.y = REPORT_LAYOUT.margin;
  }

  private rule(y: number, width: number): void {
    this.doc.setDrawColor(REPORT_THEME.line);
    this.doc.setLineWidth(width);
    this.doc.line(REPORT_LAYOUT.margin, y, this.pageWidth - REPORT_LAYOUT.margin, y);
  }

  private lines(value: string, width = this.contentWidth, size: number = REPORT_TYPE.body, weight: "normal" | "bold" = "normal"): string[] {
    const text = printed(value);
    this.setFont(text, size, weight);
    return this.doc.splitTextToSize(text, width) as string[];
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
    const text = typeof value === "string" ? printed(value) : value;
    this.setFont(typeof text === "string" ? text : text.join(" "), size, weight);
    this.doc.setTextColor(color);
    this.doc.text(text, x, y, { align, lineHeightFactor: LINE_HEIGHT * this.doc.internal.scaleFactor });
  }
}

async function registerReportFonts(doc: jsPDF): Promise<string> {
  try {
    fontAssetsPromise ??= Promise.all(FONT_FILES.map(({ url }) => fetchAssetBase64(url))).catch(() => null);
    const fonts = await fontAssetsPromise;
    if (!fonts) return BUILTIN_FONT;
    for (const [index, { family, style }] of FONT_FILES.entries()) {
      const file = `${family}-${style}.ttf`;
      doc.addFileToVFS(file, fonts[index]!);
      doc.addFont(file, family, style);
    }
    return FONT_FAMILY;
  } catch {
    return BUILTIN_FONT;
  }
}

/** The letters of a registered font, by their code. */
function lettersOf(doc: jsPDF, family: string): Record<number, number> {
  const { metadata } = (doc.internal as unknown as { getFont: (family: string, style: string) => { metadata: { cmap?: { unicode: { codeMap: Record<number, number> } } } } }).getFont(family, "normal");
  return metadata.cmap?.unicode.codeMap ?? {};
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

/** The room a picture takes at full width, up to `maxHeight`. */
export function pictureHeight(png: string | undefined, width: number, maxHeight: number): number {
  if (!png) return Math.min(maxHeight, UNAVAILABLE_HEIGHT);
  const pixels = pngDimensions(png);
  return fitImage(pixels.width, pixels.height, width, maxHeight).height;
}

function fitImage(pixelWidth: number, pixelHeight: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const naturalWidth = pixelWidth / PICTURE_DPI * 25.4;
  const naturalHeight = pixelHeight / PICTURE_DPI * 25.4;
  const scale = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight);
  return {
    width: Math.max(0.2, naturalWidth * scale),
    height: Math.max(0.2, naturalHeight * scale)
  };
}
