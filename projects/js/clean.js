// Exposes two globals: cleanHtml(html, options) and plainToHtml(text, options).

const DROP = /^(script|style|head|meta|title|link|img|xml|[ov]:.*)$/; // o: and v: are Word's
const BLOCK = /^(p|div|li|ul|ol|dl|dt|dd|h[1-6]|blockquote|pre|table|tr|hr|section|article|header|footer|main|aside|nav|figure|figcaption)$/;
const HEADING = /^h[1-6]$/;
const MARK = {
  i: 'em', em: 'em', cite: 'em', dfn: 'em',
  b: 'strong', strong: 'strong',
  s: 's', strike: 's', del: 's',
  code: 'code', kbd: 'code', samp: 'code',
};

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------- HTML ----------

// The output is built from scratch out of text "runs" ({ text, marks }), so nothing
// from the input survives except escaped text. A <br> is a run whose text is '\n'.
function cleanHtml(html, { paragraphs = true } = {}) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const blocks = [[]];

  (function walk(node, marks) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        blocks.at(-1).push({ text: child.data.replace(/\s+/g, ' '), marks }); // \s includes nbsp
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const name = child.localName;
        if (DROP.test(name)) continue;
        if (name === 'br') { blocks.at(-1).push({ text: '\n', marks }); continue; }
        // A space between table cells, so their words are not glued together.
        if (name === 'td' || name === 'th') blocks.at(-1).push({ text: ' ', marks });
        if (BLOCK.test(name)) blocks.push([]);
        walk(child, marksFor(child, name, marks));
        if (BLOCK.test(name)) blocks.push([]);
      }
    }
  })(body, []);

  const parts = blocks.map((runs) => serialize(tidy(runs))).filter(Boolean);
  return paragraphs ? parts.map((p) => `<p>${p}</p>`).join('') : parts.join('<br><br>');
}

// Marks active inside an element: its tag first, then its inline style, which wins
// (Google Docs wraps everything in <b style="font-weight:normal">).
function marksFor(el, name, marks) {
  const set = (mark, on) => {
    if (!on) marks = marks.filter((m) => m !== mark);
    else if (!marks.includes(mark)) marks = [...marks, mark];
  };
  if (MARK[name]) set(MARK[name], true);
  // Browsers copy headings with an inline bold style; headings must end up plain.
  if (HEADING.test(name) || !el.style) return marks;
  const { fontStyle, fontWeight } = el.style;
  if (fontStyle === 'italic') set('em', true);
  if (fontStyle === 'normal') set('em', false);
  if (/^(bold|bolder|[6-9]00)$/.test(fontWeight)) set('strong', true);
  if (/^(normal|400)$/.test(fontWeight)) set('strong', false);
  return marks;
}

function sharedMarks(a, b) {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return a.slice(0, n);
}

// Collapse whitespace across runs, and trim spaces and breaks at the block's edges.
function tidy(runs) {
  const out = [];
  const trimLastSpace = () => {
    if (!out.length) return;
    out.at(-1).text = out.at(-1).text.replace(/ $/, '');
    if (!out.at(-1).text) out.pop();
  };
  for (let { text, marks } of runs) {
    if (text === '\n') trimLastSpace();
    if (!out.length) text = text.trimStart();
    else if (/\s$/.test(out.at(-1).text)) text = text.replace(/^ /, '');
    if (!text) continue;
    out.push({ text, marks });
  }
  while (out.length && !out.at(-1).text.trim()) out.pop();
  trimLastSpace();
  // Formatting on a blank run (space or <br>) is invisible: only keep what both sides share.
  const shareWith = (i, j) => {
    if (!out[i].text.trim()) out[i].marks = sharedMarks(out[j].marks, out[i].marks);
  };
  for (let i = 1; i < out.length; i++) shareWith(i, i - 1);
  for (let i = out.length - 2; i > 0; i--) shareWith(i, i + 1);
  return out;
}

// Only open/close the marks that change between runs, so equal neighbours merge.
function serialize(runs) {
  let html = '';
  let open = [];
  for (const { text, marks } of [...runs, { text: '', marks: [] }]) {
    const keep = sharedMarks(open, marks).length;
    html += open.slice(keep).reverse().map((m) => `</${m}>`).join('');
    html += marks.slice(keep).map((m) => `<${m}>`).join('');
    html += text === '\n' ? '<br>' : escapeText(text);
    open = marks;
  }
  return html;
}

// ---------- Plain text ----------

const MARKER = { '*': 'strong', _: 'em', '~': 's', '```': 'code' };

// Either a URL (left untouched) or marker + text + same marker, where the markers have no
// space on the inside, and no letter, digit or repeated marker on the outside.
const MARKED = /(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}])(```|[*_~])(?<!\1\1)(?!\1|\s)(.+?)(?<!\s)\1(?!\1|[\p{L}\p{N}])/gu;

function convertMarkers(line) {
  return line.replace(MARKED, (match, marker, inner) => {
    if (!marker) return match;
    const tag = MARKER[marker];
    return `<${tag}>${tag === 'code' ? inner : convertMarkers(inner)}</${tag}>`;
  });
}

function plainToHtml(text, { whatsapp = true, paragraphs = true } = {}) {
  let html = escapeText(text.replace(/\r\n?/g, '\n')).replace(/"/g, '&quot;');
  if (whatsapp) html = html.split('\n').map(convertMarkers).join('\n');
  if (!paragraphs) return html.replace(/\n/g, '<br>');
  return html
    .split(/\n(?:[^\S\n]*\n)+/)
    .map((p) => p.replace(/^\n+|\n+$/g, ''))
    .filter((p) => p.trim())
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}
