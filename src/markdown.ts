/**
 * Lightweight, strictly XSS-safe Markdown-to-HTML renderer for AI assistant responses.
 * Escapes all HTML entities first before applying structural formatting.
 */
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(escaped: string): string {
  let out = escaped;
  // Inline code spans (protect contents from bold/italic replacement)
  const codePlaceholders: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code class="md-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Bold **text** or __text__
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");

  // Italic *text*
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");

  // Restore inline code spans
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx: string) => codePlaceholders[Number(idx)] ?? "");
  return out;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

export function renderMarkdownSafe(raw: string): string {
  if (!raw) return "";
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ```
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = escapeHtml(fenceMatch[1] || "");
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(escapeHtml(lines[i]));
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        `<pre class="md-pre">${lang ? `<span class="md-lang">${lang}</span>` : ""}<code>${codeLines.join(
          "\n"
        )}</code></pre>`
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(`<hr class="md-hr" />`);
      i++;
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length);
      blocks.push(`<h${level + 1} class="md-h md-h${level}">${renderInline(escapeHtml(headingMatch[2].trim()))}</h${level + 1}>`);
      i++;
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers
        .map((h) => `<th>${renderInline(escapeHtml(h))}</th>`)
        .join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr>${headers
              .map((_, idx) => `<td>${renderInline(escapeHtml(r[idx] ?? ""))}</td>`)
              .join("")}</tr>`
        )
        .join("")}</tbody>`;
      blocks.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(renderInline(escapeHtml(lines[i].replace(/^\s*>\s?/, ""))));
        i++;
      }
      blocks.push(`<blockquote class="md-quote">${qLines.join("<br />")}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(
          `<li>${renderInline(escapeHtml(lines[i].replace(/^\s*[-*•]\s+/, "")))}</li>`
        );
        i++;
      }
      blocks.push(`<ul class="md-ul">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(
          `<li>${renderInline(escapeHtml(lines[i].replace(/^\s*\d+[.)]\s+/, "")))}</li>`
        );
        i++;
      }
      blocks.push(`<ol class="md-ol">${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (merge consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*(#{1,4}\s+|```|>\s?|[-*•]\s+|\d+[.)]\s+|([-*_])\2{2,}\s*$)/.test(lines[i])
    ) {
      if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        break;
      }
      paraLines.push(renderInline(escapeHtml(lines[i])));
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push(`<p class="md-p">${paraLines.join("<br />")}</p>`);
    }
  }

  return blocks.join("");
}
