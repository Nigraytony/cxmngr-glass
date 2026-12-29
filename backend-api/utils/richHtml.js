const sanitizeHtml = require('sanitize-html')

// Empty <div data-cx-plan-marker="team-start"> elements mark the parts of a Cx
// Plan that "Refresh data tables" replaces (src/utils/cxPlanTemplate.ts).
const MARKER = 'data-cx-plan-marker'
const MARKER_NAME_RE = /^[a-z][a-z0-9-]*-(?:start|end)$/
const COMMENT_MARKER_RE = /<!--\s*cx-plan:([a-z][a-z0-9-]*-(?:start|end))\s*-->/gi

/** Clean the rich text of an activity's description before it is saved. */
function sanitizeActivityHtml(html) {
  // Older plans use comments, which the sanitizer drops.
  const source = String(html || '').replace(COMMENT_MARKER_RE, (_m, name) => `<div ${MARKER}="${name.toLowerCase()}"></div>`)
  return sanitizeHtml(source, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['h1', 'h2', 'h3', 'img']),
    allowedAttributes: {
      a: ['href', 'name', 'target'],
      img: ['src', 'alt'],
      div: [MARKER],
    },
    transformTags: {
      div: (tagName, attribs) => ({ tagName, attribs: MARKER_NAME_RE.test(attribs[MARKER] || '') ? { [MARKER]: attribs[MARKER] } : {} }),
    },
  })
}

module.exports = { sanitizeActivityHtml }
