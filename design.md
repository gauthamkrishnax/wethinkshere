colors to use:
#FFF8F4
#FAE7EC
#D2042D
#503941
#F0D7DF

# Wall design

- Warm cream canvas with blush-pink surfaces and cherry-red (`#D2042D`) accents.
- Use Fredoka for the wordmark and headings, with Nunito for interface text.
  Bundle fonts locally rather than requesting them from a font service.
- The wall shows photos and video posters in a shuffled order.
  Reloading the wall reshuffles it. Loading more adds a shuffled batch
  without reordering the memories already on the wall.
  Use compact, borderless tiles with rounded corners and 8px gaps.
  Match each tile to the media's aspect ratio so it fills the tile with
  minimal cropping; keep unusually wide or tall frames intact.
- Give wall previews a cherry duotone, from deep plum shadows to warm
  cream highlights. The viewer and downloads retain the media's colors.
  Fade and slide each loaded preview into view once; skip the animation
  for reduced motion.
- Show media uncropped in a full-screen plum lightbox, with Close, Download,
  and Delete outside the frame. Omit dates and caption controls. The upload
  form does not ask for a caption.
- Use React Photo Album's row layout engine to group the previews by aspect
  ratio. Stack the rows into screen-width pages that continue sideways.
- The gallery fills the available viewport height below the header. Browse
  sideways by swiping, scrolling, or using the arrow keys. Approaching the
  right edge requests the next batch without moving existing pages. Render
  only nearby pages with lazy previews; at the end, stop without repeating.
- Give login and panels a soft scrapbook feel with rounded corners and gentle
  shadows. Keep copy short; preserve actionable errors and upload consent.
- Use warm, simple prompts when adding a memory. Save format and size details
  for when they help someone fix an upload problem.
