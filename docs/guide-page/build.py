#!/usr/bin/env python3
"""Turn docs/PANEL_GUIDE.md (our own subset of Markdown) into the shareable guide page.

    python3 docs/guide-page/build.py /tmp/panel-guide.html

The page references screenshots as guide/*.jpg: publish them next to it from docs/guide/.
"""
import html, re, sys, pathlib

SRC = pathlib.Path(__file__).resolve().parent.parent / "PANEL_GUIDE.md"
OUT = pathlib.Path(sys.argv[1])

def inline(t: str) -> str:
    t = html.escape(t, quote=False)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    t = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", t)
    t = re.sub(r"(?<![*\w])\*([^*]+)\*(?!\w)", r"<em>\1</em>", t)
    t = re.sub(r"\[([^\]]+)\]\(#([^)]+)\)", r'<a href="#\2">\1</a>', t)
    return t

def slug(t: str) -> str:
    t = t.lower()
    t = re.sub(r"[^\w\s-]", "", t)
    return re.sub(r"\s+", "-", t.strip())

lines = SRC.read_text().split("\n")
out, toc = [], []
i = 0
section_open = False
while i < len(lines):
    ln = lines[i]
    if ln.startswith("# "):
        i += 1; continue  # page title is in the header
    if ln.strip() == "**Sections**":
        # skip the markdown table of contents; the page builds its own
        i += 1
        while i < len(lines) and (lines[i].startswith(tuple("0123456789")) or not lines[i].strip()):
            i += 1
        continue
    if ln.strip() == "---":
        i += 1; continue
    m = re.match(r"^(##|###) (.+)$", ln)
    if m:
        level, text = m.groups()
        sid = slug(text)
        if level == "##":
            if section_open: out.append("</section>")
            out.append(f'<section id="{sid}" class="sec">')
            section_open = True
            toc.append((sid, text))
            num = re.match(r"^(\d+)\. (.*)$", text)
            if num:
                out.append(f'<h2><span class="num">{num.group(1)}</span>{inline(num.group(2))}</h2>')
            else:
                out.append(f"<h2>{inline(text)}</h2>")
        else:
            out.append(f'<h3 id="{sid}">{inline(text)}</h3>')
        i += 1; continue
    m = re.match(r"^!\[([^\]]*)\]\(([^)]+)\)$", ln.strip())
    if m:
        alt, src = m.groups()
        out.append(f'<figure><a href="{src}" target="_blank" rel="noopener"><img src="{src}" alt="{html.escape(alt)}" loading="lazy" width="1280" height="800"></a><figcaption>{html.escape(alt)} — tap to enlarge</figcaption></figure>')
        i += 1; continue
    if ln.startswith(">"):
        buf = []
        while i < len(lines) and lines[i].startswith(">"):
            buf.append(lines[i].lstrip("> ").rstrip()); i += 1
        out.append(f'<aside class="note">{inline(" ".join(buf))}</aside>')
        continue
    if ln.startswith("|"):
        rows = []
        while i < len(lines) and lines[i].startswith("|"):
            rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")]); i += 1
        head, body = rows[0], [r for r in rows[2:]]
        t = ['<div class="tablewrap"><table><thead><tr>' + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead><tbody>"]
        for r in body:
            t.append("<tr>" + "".join(f'<td class="{"yes" if c.startswith("✔") else "no" if c in ("—", "-") else ""}">{inline(c)}</td>' for c in r) + "</tr>")
        t.append("</tbody></table></div>")
        out.append("".join(t)); continue
    if re.match(r"^\s*- \[ \] ", ln):
        items = []
        while i < len(lines) and re.match(r"^\s*- \[ \] ", lines[i]):
            items.append(re.sub(r"^\s*- \[ \] ", "", lines[i])); i += 1
        group = f"chk-{len(out)}"
        out.append('<ul class="checklist">' + "".join(f'<li><label><input type="checkbox" id="{group}-{n}" data-key="{group}-{n}"> <span>{inline(it)}</span></label></li>' for n, it in enumerate(items)) + "</ul>")
        continue
    if re.match(r"^\s*(- |\d+\. )", ln):
        ordered = bool(re.match(r"^\s*\d+\. ", ln))
        items = []
        while i < len(lines) and (re.match(r"^\s*(- |\d+\. )", lines[i]) or (lines[i].startswith("  ") and lines[i].strip() and items)):
            l2 = lines[i]
            if re.match(r"^\s*(- |\d+\. )", l2) and not l2.startswith("    "):
                items.append([re.sub(r"^\s*(- |\d+\. )", "", l2)])
            else:
                items[-1].append(l2.strip())
            i += 1
        tag = "ol" if ordered else "ul"
        lis = []
        for it in items:
            first, rest = it[0], it[1:]
            sub = [r for r in rest if re.match(r"^(- |\d+\. )", r)]
            cont = [r for r in rest if not re.match(r"^(- |\d+\. )", r)]
            text = inline(" ".join([first] + cont))
            if sub:
                text += "<ul>" + "".join(f"<li>{inline(re.sub(r'^(- |\d+\. )', '', s))}</li>" for s in sub) + "</ul>"
            lis.append(f"<li>{text}</li>")
        out.append(f"<{tag}>" + "".join(lis) + f"</{tag}>")
        continue
    if not ln.strip():
        i += 1; continue
    buf = []
    while i < len(lines) and lines[i].strip() and not re.match(r"^(#|!\[|>|\||\s*- |\s*\d+\. |---)", lines[i]):
        buf.append(lines[i].strip()); i += 1
    text = " ".join(buf)
    cls = ' class="foot"' if text.startswith("*Guide") else ""
    out.append(f"<p{cls}>{inline(text)}</p>")
if section_open: out.append("</section>")

toc_html = "".join(f'<li><a href="#{sid}">{inline(t)}</a></li>' for sid, t in toc)
tpl = pathlib.Path(__file__).with_name("template.html").read_text()
OUT.write_text(tpl.replace("{{TOC}}", toc_html).replace("{{BODY}}", "\n".join(out)))
print(f"sections {len(toc)}, wrote {OUT} ({OUT.stat().st_size // 1024} KB)")
