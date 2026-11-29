-- GLightbox detects images by file extension and does not know .jxl,
-- so it opens those links as iframes (which downloads the file).
-- Quarto's `type` image attribute is meant to fix this but is not forwarded,
-- so mark lightbox links to .jxl files as images explicitly.
function Link(el)
  if el.classes:includes("lightbox") and el.target:lower():match("%.jxl$") then
    el.attributes["data-type"] = "image"
    return el
  end
end
