#!/usr/bin/env python3
"""将 docs/方案文档.md 生成正式的 docs/方案文档.docx（仅使用 Python 标准库）。"""

import os
import re
import zipfile
from xml.sax.saxutils import escape

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
MD_PATH = os.path.join(ROOT, 'docs', '方案文档.md')
DOCX_PATH = os.path.join(ROOT, 'docs', '方案文档.docx')


def run_xml(text, bold=False, size=21, color=None, mono=False):
    text = str(text or '')
    if not text:
        return ''
    font = 'Consolas' if mono else '微软雅黑'
    props = [
        f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/>',
        f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>'
    ]
    if bold:
        props.insert(0, '<w:b/><w:bCs/>')
    if color:
        props.append(f'<w:color w:val="{color}"/>')
    space = ' xml:space="preserve"' if (text.startswith(' ') or text.endswith(' ')) else ''
    return f'<w:r><w:rPr>{"".join(props)}</w:rPr><w:t{space}>{escape(text)}</w:t></w:r>'


def inline_runs(text, base_size=21, base_bold=False):
    # 支持 **加粗** 与 `代码` 行内格式
    tokens = re.split(r'(\*\*[^*]+\*\*|`[^`]+`)', text)
    out = []
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith('**') and tok.endswith('**'):
            out.append(run_xml(tok[2:-2], bold=True, size=base_size))
        elif tok.startswith('`') and tok.endswith('`'):
            out.append(run_xml(tok[1:-1], bold=base_bold, size=max(18, base_size - 1), mono=True))
        else:
            out.append(run_xml(tok, bold=base_bold, size=base_size))
    return ''.join(out)


def para(text='', kind='normal'):
    if kind == 'title':
        ppr = '<w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="240"/></w:pPr>'
        return f'<w:p>{ppr}{run_xml(text, bold=True, size=32, color="1D4ED8")}</w:p>'
    if kind == 'h2':
        ppr = '<w:pPr><w:spacing w:before="280" w:after="120"/><w:keepNext/></w:pPr>'
        return f'<w:p>{ppr}{run_xml(text, bold=True, size=28, color="1A1D21")}</w:p>'
    if kind == 'h3':
        ppr = '<w:pPr><w:spacing w:before="200" w:after="80"/><w:keepNext/></w:pPr>'
        return f'<w:p>{ppr}{run_xml(text, bold=True, size=24, color="2563EB")}</w:p>'
    if kind == 'quote':
        ppr = '<w:pPr><w:ind w:left="240"/><w:spacing w:after="80"/></w:pPr>'
        return f'<w:p>{ppr}{run_xml(text, size=19, color="5B6470")}</w:p>'
    if kind == 'bullet':
        ppr = '<w:pPr><w:ind w:left="360" w:hanging="200"/><w:spacing w:after="60" w:line="300" w:lineRule="auto"/></w:pPr>'
        return f'<w:p>{ppr}{run_xml("• ", bold=True, size=21)}{inline_runs(text)}</w:p>'
    ppr = '<w:pPr><w:spacing w:after="100" w:line="310" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>'
    return f'<w:p>{ppr}{inline_runs(text)}</w:p>'


def table_xml(rows):
    if not rows:
        return ''
    cols = max(len(r) for r in rows)
    total_width = 9638
    if cols == 6:
        ratios = [0.17, 0.16, 0.17, 0.17, 0.16, 0.17]
    else:
        ratios = [1.0 / cols] * cols
    widths = [int(total_width * r) for r in ratios]
    widths[-1] += total_width - sum(widths)

    borders = (
        '<w:tblBorders>'
        '<w:top w:val="single" w:sz="4" w:color="CBD5E1"/>'
        '<w:left w:val="single" w:sz="4" w:color="CBD5E1"/>'
        '<w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/>'
        '<w:right w:val="single" w:sz="4" w:color="CBD5E1"/>'
        '<w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/>'
        '<w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/>'
        '</w:tblBorders>'
    )
    tbl_pr = f'<w:tblPr><w:tblW w:w="{total_width}" w:type="dxa"/>{borders}<w:tblLayout w:type="fixed"/></w:tblPr>'
    grid = '<w:tblGrid>' + ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths) + '</w:tblGrid>'

    trs = []
    for r_idx, row in enumerate(rows):
        cells = []
        for c_idx in range(cols):
            val = row[c_idx] if c_idx < len(row) else ''
            shade = '<w:shd w:val="clear" w:color="auto" w:fill="EEF4FF"/>' if r_idx == 0 else ''
            tc_pr = f'<w:tcPr><w:tcW w:w="{widths[c_idx]}" w:type="dxa"/>{shade}<w:vAlign w:val="top"/></w:tcPr>'
            ppr = '<w:pPr><w:spacing w:before="40" w:after="40" w:line="260" w:lineRule="auto"/></w:pPr>'
            p_xml = f'<w:p>{ppr}{inline_runs(val, base_size=18, base_bold=(r_idx == 0))}</w:p>'
            cells.append(f'<w:tc>{tc_pr}{p_xml}</w:tc>')
        trs.append('<w:tr>' + ''.join(cells) + '</w:tr>')
    return f'<w:tbl>{tbl_pr}{grid}{"".join(trs)}</w:tbl>' + para('', 'normal')


def parse_md_to_body(md_text):
    lines = md_text.splitlines()
    body = []
    i = 0
    first_title = True
    while i < len(lines):
        line = lines[i].rstrip()
        stripped = line.strip()
        if not stripped or stripped == '---':
            i += 1
            continue
        if stripped.startswith('|'):
            tbl_lines = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                tbl_lines.append(lines[i].strip())
                i += 1
            rows = []
            for tl in tbl_lines:
                cells = [c.strip() for c in tl.strip('|').split('|')]
                if all(re.fullmatch(r':?-{2,}:?', c.replace(' ', '')) for c in cells):
                    continue
                rows.append(cells)
            body.append(table_xml(rows))
            continue
        if stripped.startswith('# '):
            body.append(para(stripped[2:].strip(), 'title' if first_title else 'h2'))
            first_title = False
        elif stripped.startswith('## '):
            body.append(para(stripped[3:].strip(), 'h2'))
        elif stripped.startswith('### '):
            body.append(para(stripped[4:].strip(), 'h3'))
        elif stripped.startswith('>'):
            body.append(para(stripped.lstrip('> ').replace('  ', ' '), 'quote'))
        elif re.match(r'^(- |\d+\. )', stripped):
            text = re.sub(r'^(- |\d+\. )', '', stripped)
            body.append(para(text, 'bullet'))
        else:
            body.append(para(stripped))
        i += 1

    sect_pr = (
        '<w:sectPr>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/>'
        '</w:sectPr>'
    )
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + \
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + \
        '<w:body>' + ''.join(body) + sect_pr + '</w:body></w:document>'


CONTENT_TYPES = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>'''

RELS = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''

DOC_RELS = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>'''

STYLES = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="微软雅黑" w:hAnsi="微软雅黑" w:eastAsia="微软雅黑"/><w:sz w:val="21"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>'''


def main():
    with open(MD_PATH, 'r', encoding='utf-8') as f:
        md = f.read()
    doc_xml = parse_md_to_body(md)
    with zipfile.ZipFile(DOCX_PATH, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('_rels/.rels', RELS)
        z.writestr('word/document.xml', doc_xml)
        z.writestr('word/_rels/document.xml.rels', DOC_RELS)
        z.writestr('word/styles.xml', STYLES)

    plain = re.sub(r'<[^>]+>', '', doc_xml)
    chinese_chars = len(re.findall(r'[\u4e00-\u9fa5]', plain))
    print(f'Generated {DOCX_PATH}')
    print(f'Plain text length: {len(plain)}, Chinese characters: {chinese_chars}')
    for h in ['一、选题背景', '二、项目介绍', '三、商业价值', '四、能力清单']:
        assert h in plain, f'Missing required heading: {h}'
    assert chinese_chars >= 800, 'Chinese content below 800 characters'
    print('All required Form B headings and >=800 Chinese chars verified.')


if __name__ == '__main__':
    main()
