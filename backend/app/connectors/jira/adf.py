"""
backend/app/connectors/jira/adf.py
------------------------------------
Atlassian Document Format (ADF) ↔ HTML converter.

Jira REST API v3 requires ALL rich-text fields (description, comment body)
to be in ADF — a proprietary JSON tree format. This module handles conversion
in both directions.

ONES stores rich text as HTML. We convert:
  ONES → Jira : html_to_adf(html_str) → ADF dict
  Jira → ONES : adf_to_html(adf_dict) → HTML str

Supported HTML elements → ADF nodes:
  <p>           → paragraph
  <strong>/<b>  → text with strong mark
  <em>/<i>      → text with em mark
  <u>           → text with underline mark
  <code>        → text with code mark
  <a href>      → text with link mark
  <ul><li>      → bulletList + listItem
  <ol><li>      → orderedList + listItem
  <h1>–<h6>    → heading
  <pre><code>   → codeBlock
  <hr>          → rule
  <br>          → hardBreak
  <img>         → media (requires re-upload — returns placeholder)

Images in ONES descriptions point to authenticated ONES CDN URLs.
These must be downloaded and re-uploaded to Jira before conversion.
The caller is responsible for this (see sync/engine.py).
"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import Any

from app.utils.logger import get_logger

logger = get_logger(__name__)


# ── ADF Builder Helpers ────────────────────────────────────────────────────────

def _doc(*content: dict) -> dict:
    return {"version": 1, "type": "doc", "content": list(content)}


def _paragraph(*inline: dict) -> dict:
    return {"type": "paragraph", "content": list(inline)}


def _text(text: str, marks: list[dict] | None = None) -> dict:
    node: dict = {"type": "text", "text": text}
    if marks:
        node["marks"] = marks
    return node


def _heading(level: int, *inline: dict) -> dict:
    return {"type": "heading", "attrs": {"level": level}, "content": list(inline)}


def _bullet_list(*items: dict) -> dict:
    return {"type": "bulletList", "content": list(items)}


def _ordered_list(*items: dict) -> dict:
    return {"type": "orderedList", "content": list(items)}


def _list_item(*content: dict) -> dict:
    return {"type": "listItem", "content": list(content)}


def _code_block(text: str, language: str = "") -> dict:
    node: dict = {"type": "codeBlock", "content": [_text(text)]}
    if language:
        node["attrs"] = {"language": language}
    return node


def _rule() -> dict:
    return {"type": "rule"}


def _hard_break() -> dict:
    return {"type": "hardBreak"}


def _mark_strong() -> dict:
    return {"type": "strong"}


def _mark_em() -> dict:
    return {"type": "em"}


def _mark_underline() -> dict:
    return {"type": "underline"}


def _mark_code() -> dict:
    return {"type": "code"}


def _mark_link(href: str) -> dict:
    return {"type": "link", "attrs": {"href": href}}


# ── HTML → ADF ────────────────────────────────────────────────────────────────

class _AdfBuilder(HTMLParser):
    """
    State-machine HTML parser that builds an ADF document tree.
    Handles nested marks (bold inside italic, links inside lists, etc.)
    """

    def __init__(self) -> None:
        super().__init__()
        self.blocks: list[dict] = []          # top-level block nodes
        self._current_inline: list[dict] = [] # inline nodes being built
        self._marks: list[dict] = []           # active marks stack
        self._current_block: str | None = None # current block tag
        self._list_stack: list[str] = []       # 'ul' or 'ol' stack
        self._list_items: list[list[dict]] = []# items for current list
        self._in_pre = False
        self._pre_content = ""
        self._heading_level = 0
        self._link_href = ""

    def handle_starttag(self, tag: str, attrs: list) -> None:
        attr_dict = dict(attrs)

        if tag in ("p",):
            self._current_block = "p"
            self._current_inline = []

        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self._heading_level = int(tag[1])
            self._current_block = "h"
            self._current_inline = []

        elif tag == "ul":
            self._list_stack.append("ul")
            self._list_items.append([])

        elif tag == "ol":
            self._list_stack.append("ol")
            self._list_items.append([])

        elif tag == "li":
            self._current_inline = []
            self._current_block = "li"

        elif tag == "pre":
            self._in_pre = True
            self._pre_content = ""

        elif tag == "hr":
            self.blocks.append(_rule())

        elif tag == "br":
            self._current_inline.append(_hard_break())

        elif tag in ("strong", "b"):
            self._marks.append(_mark_strong())

        elif tag in ("em", "i"):
            self._marks.append(_mark_em())

        elif tag == "u":
            self._marks.append(_mark_underline())

        elif tag == "code" and not self._in_pre:
            self._marks.append(_mark_code())

        elif tag == "a":
            href = attr_dict.get("href", "")
            if href:
                self._link_href = href
                self._marks.append(_mark_link(href))

        elif tag == "img":
            # Images must be pre-converted to Jira media nodes by the caller.
            # Here we insert a placeholder text so the user knows to fix it.
            src = attr_dict.get("src", "")
            alt = attr_dict.get("alt", "image")
            placeholder = _text(f"[Image: {alt}]", [])
            self._current_inline.append(placeholder)

    def handle_endtag(self, tag: str) -> None:
        if tag == "p":
            if self._current_inline:
                self.blocks.append(_paragraph(*self._current_inline))
            self._current_inline = []
            self._current_block = None

        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            if self._current_inline:
                self.blocks.append(_heading(self._heading_level, *self._current_inline))
            self._current_inline = []
            self._heading_level = 0

        elif tag == "li":
            if self._list_items:
                inline = list(self._current_inline)
                self._list_items[-1].append(_list_item(_paragraph(*inline)))
            self._current_inline = []

        elif tag in ("ul", "ol"):
            if self._list_stack and self._list_items:
                list_type = self._list_stack.pop()
                items = self._list_items.pop()
                if list_type == "ul":
                    self.blocks.append(_bullet_list(*items))
                else:
                    self.blocks.append(_ordered_list(*items))

        elif tag == "pre":
            self.blocks.append(_code_block(self._pre_content.strip()))
            self._in_pre = False
            self._pre_content = ""

        elif tag in ("strong", "b", "em", "i", "u", "a"):
            if self._marks:
                self._marks.pop()

        elif tag == "code" and not self._in_pre:
            if self._marks:
                self._marks.pop()

    def handle_data(self, data: str) -> None:
        if self._in_pre:
            self._pre_content += data
            return
        text = data
        if not text:
            return
        # Only emit text nodes that have actual content
        if text.strip() or text in (" ", "\xa0"):
            node = _text(text, list(self._marks) if self._marks else None)
            self._current_inline.append(node)

    def get_doc(self) -> dict:
        # Flush any remaining inline content as a paragraph
        if self._current_inline:
            self.blocks.append(_paragraph(*self._current_inline))
        if not self.blocks:
            self.blocks.append(_paragraph(_text("")))
        return _doc(*self.blocks)


def html_to_adf(html: str) -> dict:
    """
    Convert an HTML string to an ADF document dict.

    Input:  "<p>Fix the <strong>login</strong> button.</p>"
    Output: {"version": 1, "type": "doc", "content": [...]}
    """
    if not html or not html.strip():
        return _doc(_paragraph(_text("")))

    try:
        builder = _AdfBuilder()
        builder.feed(html)
        doc = builder.get_doc()
        return doc
    except Exception as exc:
        logger.warning("html_to_adf_failed", error=str(exc), fallback="plain_text")
        # Fallback: wrap plain text in a paragraph
        plain = re.sub(r"<[^>]+>", " ", html).strip()
        return _doc(_paragraph(_text(plain)))


# ── ADF → HTML ────────────────────────────────────────────────────────────────

def adf_to_text(adf: dict | None) -> str:
    """
    Extract plain text from an ADF document dict.
    Useful for Jira Server/Data Center which uses plain strings instead of ADF trees.
    """
    if not adf:
        return ""
    if isinstance(adf, str):
        return adf
    if not isinstance(adf, dict):
        return str(adf)

    texts: list[str] = []

    def _extract(node: Any) -> None:
        if isinstance(node, dict):
            ntype = node.get("type", "")
            if ntype == "text":
                texts.append(node.get("text", ""))
            elif ntype in ("paragraph", "heading"):
                for c in node.get("content", []):
                    _extract(c)
                texts.append("\n")
            elif ntype == "hardBreak":
                texts.append("\n")
            else:
                for v in node.values():
                    _extract(v)
        elif isinstance(node, list):
            for item in node:
                _extract(item)

    _extract(adf)
    return "".join(texts).strip()


def adf_to_html(adf: dict | None) -> str:
    """
    Convert an ADF document dict to an HTML string.

    Input:  {"version": 1, "type": "doc", "content": [...]}
    Output: "<p>Fix the <strong>login</strong> button.</p>"
    """
    if not adf:
        return ""
    if adf.get("type") != "doc":
        logger.warning("adf_to_html_not_doc", type=adf.get("type"))
        return ""

    try:
        parts = [_render_node(node) for node in adf.get("content", [])]
        return "".join(parts)
    except Exception as exc:
        logger.warning("adf_to_html_failed", error=str(exc))
        return ""


def _render_node(node: dict) -> str:
    """Recursively render an ADF node to HTML."""
    t = node.get("type", "")
    content = node.get("content", [])
    attrs = node.get("attrs", {})

    if t == "doc":
        return "".join(_render_node(c) for c in content)

    elif t == "paragraph":
        inner = "".join(_render_node(c) for c in content)
        return f"<p>{inner}</p>"

    elif t == "heading":
        level = attrs.get("level", 1)
        inner = "".join(_render_node(c) for c in content)
        return f"<h{level}>{inner}</h{level}>"

    elif t == "bulletList":
        items = "".join(_render_node(c) for c in content)
        return f"<ul>{items}</ul>"

    elif t == "orderedList":
        items = "".join(_render_node(c) for c in content)
        return f"<ol>{items}</ol>"

    elif t == "listItem":
        inner = "".join(_render_node(c) for c in content)
        # Strip wrapping <p> from listItem paragraphs
        inner = re.sub(r"^<p>(.*)</p>$", r"\1", inner, flags=re.DOTALL)
        return f"<li>{inner}</li>"

    elif t == "codeBlock":
        lang = attrs.get("language", "")
        inner = "".join(_render_node(c) for c in content)
        lang_attr = f' class="language-{lang}"' if lang else ""
        return f"<pre><code{lang_attr}>{inner}</code></pre>"

    elif t == "rule":
        return "<hr/>"

    elif t == "hardBreak":
        return "<br/>"

    elif t == "text":
        text = node.get("text", "")
        # Escape HTML entities
        text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        # Apply marks
        for mark in node.get("marks", []):
            text = _apply_mark(mark, text)
        return text

    elif t == "mention":
        display = attrs.get("text", attrs.get("id", ""))
        return f"<span class='mention'>@{display}</span>"

    elif t == "emoji":
        return attrs.get("text", "")

    else:
        # Unknown node type — render children if any
        return "".join(_render_node(c) for c in content)


def _apply_mark(mark: dict, text: str) -> str:
    """Wrap text in the HTML tag corresponding to an ADF mark."""
    t = mark.get("type", "")
    attrs = mark.get("attrs", {})

    if t == "strong":
        return f"<strong>{text}</strong>"
    elif t == "em":
        return f"<em>{text}</em>"
    elif t == "underline":
        return f"<u>{text}</u>"
    elif t == "code":
        return f"<code>{text}</code>"
    elif t == "link":
        href = attrs.get("href", "#")
        return f'<a href="{href}">{text}</a>'
    elif t == "strike":
        return f"<s>{text}</s>"
    else:
        return text
