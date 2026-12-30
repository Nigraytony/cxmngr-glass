/**
 * CXMA Agent — tool definitions and executor
 *
 * Each tool is defined once in a provider-agnostic schema.
 * getClaudeTools() returns { name, description, input_schema }; the adapters in
 * utils/ai convert that to each provider's own format.
 * executeTool() runs the actual CRUD operation against MongoDB.
 *
 * All operations are scoped to the projectId from context — cross-project
 * access is structurally impossible here.
 */

const crypto = require('crypto')

const Task = require('../models/task')
const { taskStatuses } = require('../models/task')
const Activity = require('../models/activity')
const { activityTypes, activityStatuses } = require('../models/activity')
const Equipment = require('../models/equipment')
const { equipmentStatuses } = require('../models/equipment')
const Issue = require('../models/issue')
const { issueStatuses, issueSeverities } = require('../models/issue')

// 'Deleted' is a soft-delete sentinel — never surface it in the agent's
// allowed status list. Use delete_task instead.
const taskStatusesPublic = taskStatuses.filter((s) => s !== 'Deleted')
const Space = require('../models/space')
const Template = require('../models/template')
const { listPresets, getPreset, buildTemplateDoc } = require('./templatePresets')
const System = require('../models/system')
const { checklistWriteProblem } = require('./checklistAccess')
const content = require('./agentContent')
const { mergeAttributeKeys } = require('./templatePush')
const { sanitizeActivityHtml } = require('./richHtml')
const { visibleActivities } = require('./activityDrafts')
const { logCreated, logUpdated, logDeleted } = require('./recordLog')
const { contentFilter } = require('./recordContent')

const BY_AGENT = { agent: true }

function isObjectId(v) {
  return /^[a-f\d]{24}$/i.test(String(v || ''))
}

function str(v, max) {
  return String(v || '').slice(0, max)
}

const NO_DATE_RE = /^(?:tbd|t\.b\.d\.?|none|null|n\/a)$/i

/**
 * Read date inputs into `{ field: Date | null }`. A field that is missing or
 * blank is left out; "TBD" gives null. Throws when a value isn't a date.
 */
function readDates(input, fields) {
  const out = {}
  for (const field of fields) {
    const raw = String(input[field] == null ? '' : input[field]).trim()
    if (!raw) continue
    const date = NO_DATE_RE.test(raw) ? null : new Date(raw)
    if (date && Number.isNaN(date.getTime())) {
      throw new Error(`${field} must be a date like 2026-04-20, not "${raw.slice(0, 60)}". Leave it out when the date isn't known, and put the timing in the description.`)
    }
    out[field] = date
  }
  return out
}

// The website shows task dates in local time, so midnight UTC would read as the
// day before in America. Midday is the same day everywhere.
function readTaskDates(input) {
  const dates = readDates(input, ['start', 'end'])
  for (const d of Object.values(dates)) {
    if (d && d.getTime() % 86_400_000 === 0) d.setUTCHours(12)
  }
  return dates
}

// Upsert attribute entries by case-insensitive key match. Returns null if
// `incoming` isn't an array (caller should skip the field). Otherwise
// returns a new array: matched keys take the incoming value but preserve
// the existing key casing; unmatched keys are appended; keys not mentioned
// in `incoming` are left as-is. Pass an empty-string value to clear.
function mergeAttributes(existing, incoming) {
  if (!Array.isArray(incoming)) return null
  const out = Array.isArray(existing)
    ? existing.map((a) => ({ key: String((a && a.key) || ''), value: String((a && a.value) || '') }))
    : []
  for (const a of incoming) {
    if (!a || typeof a !== 'object') continue
    const key = String(a.key || '').trim().slice(0, 80)
    if (!key) continue
    const value = String(a.value == null ? '' : a.value).slice(0, 500)
    const idx = out.findIndex((e) => String(e.key || '').toLowerCase() === key.toLowerCase())
    if (idx >= 0) {
      out[idx] = { key: out[idx].key, value }
    } else {
      out.push({ key, value })
    }
  }
  return out
}

// Resolve a plain-text `description` and/or a rich `descriptionHtml` into
// the single descriptionHtml string the Activity model stores. Plain text
// is wrapped in <p> tags so the editor renders it cleanly. Returns
// undefined when neither field is provided (caller should leave the
// current value untouched in update paths).
function resolveDescriptionHtml(input) {
  if (input && typeof input.descriptionHtml === 'string') {
    return sanitizeActivityHtml(input.descriptionHtml)
  }
  if (input && typeof input.description === 'string') {
    const text = input.description.trim()
    if (!text) return ''
    const html = text
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br/>')}</p>`)
      .join('')
    return sanitizeActivityHtml(html)
  }
  return undefined
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Generate a short random key for table columns (matches the UI's _colKey shape).
function colKey() { return 'c' + Math.random().toString(36).slice(2, 8) }

// Default column preset — used when an agent creates a standard/Points test
// without specifying columns. Mirrors the UI's "Points Verification" preset.
const DEFAULT_POINTS_COLUMNS = ['System Point', 'BAS', 'Field', 'Offset', 'Pass']

// Normalize an agent-provided functional test into the shape FunctionalTestsPanel expects.
// Supports both kind='sequence' (step/expected/actual rows) and kind='standard'
// (Points/Tabular with columns[] + tableRows[]).
function normalizeFunctionalTest(t, index) {
  const raw = (t && typeof t === 'object') ? t : {}
  const rawRows = Array.isArray(raw.rows) ? raw.rows : []
  const rawCols = Array.isArray(raw.columns) ? raw.columns
    : (raw.table && Array.isArray(raw.table.columns) ? raw.table.columns : null)
  const rawTableRows = Array.isArray(raw.tableRows) ? raw.tableRows
    : (raw.table && Array.isArray(raw.table.rows) ? raw.table.rows : null)

  // Infer kind when not set: rows with step/expected → sequence; columns or tableRows → standard.
  let kind = (raw.kind === 'standard' || raw.kind === 'sequence') ? raw.kind : null
  if (!kind) {
    if (rawCols || rawTableRows) kind = 'standard'
    else if (rawRows.some((r) => r && (r.step || r.expected))) kind = 'sequence'
    else kind = 'sequence'
  }

  const base = {
    number: raw.number != null ? raw.number : (index + 1),
    name: str(raw.name, 200),
    description: str(raw.description, 2000),
    notes: str(raw.notes, 2000),
    pass: typeof raw.pass === 'boolean' ? raw.pass : null,
    issues: [],
    kind,
  }

  if (kind === 'sequence') {
    return {
      ...base,
      rows: rawRows.length ? rawRows.map((r) => ({
        step: str(r && r.step, 500),
        expected: str(r && r.expected, 500),
        actual: str(r && r.actual, 500),
        pass: typeof (r && r.pass) === 'boolean' ? r.pass : null,
        notes: str(r && r.notes, 500),
      })) : [{ step: '', expected: '', actual: '', pass: null, notes: '' }],
    }
  }

  // kind === 'standard' (Points / Tabular)
  const colNames = (rawCols && rawCols.length)
    ? rawCols.slice(0, 12).map((c, i) => {
        if (typeof c === 'string') return c.trim() || `Column ${i + 1}`
        return str((c && c.name) || `Column ${i + 1}`, 100)
      })
    : DEFAULT_POINTS_COLUMNS.slice()
  const columns = colNames.map((name) => ({ key: colKey(), name }))
  const nameToKey = {}
  for (const c of columns) nameToKey[c.name.toLowerCase()] = c.key
  const srcRows = rawTableRows || []
  const rows = srcRows.map((r) => {
    const row = {}
    for (const c of columns) row[c.key] = ''
    if (r && typeof r === 'object') {
      for (const [k, v] of Object.entries(r)) {
        const key = nameToKey[String(k).toLowerCase()]
        if (key) row[key] = str(v, 500)
      }
    }
    return row
  })
  if (!rows.length) {
    const blank = {}
    for (const c of columns) blank[c.key] = ''
    rows.push(blank)
  }
  return { ...base, rows: [], table: { columns, rows } }
}

function normalizeFunctionalTests(arr) {
  if (!Array.isArray(arr)) return []
  return arr.map((t, i) => normalizeFunctionalTest(t, i))
}

// ---------------------------------------------------------------------------
// Tool definitions (provider-agnostic)
// ---------------------------------------------------------------------------

const TOOLS = [
  // ── PROJECT OVERVIEW ───────────────────────────────────────────────────
  {
    name: 'get_project_summary',
    description: 'Get counts of all record types in the current project (spaces, systems, templates, equipment, tasks, activities, issues). Useful before a big build to see what already exists.',
    properties: {},
    required: [],
  },

  // ── TASKS ──────────────────────────────────────────────────────────────
  {
    name: 'list_tasks',
    description: 'List tasks for the current project. Returns id, name, status, wbs, start, and end for each task.',
    properties: {
      status: { type: 'string', enum: taskStatusesPublic, description: `Filter by status. One of: ${taskStatusesPublic.join(', ')}.` },
      search: { type: 'string', description: 'Search in task names and notes (partial match)' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'get_task',
    description: 'Fetch one task with its notes. Use this to answer questions about a task, and before changing its notes.',
    properties: {
      id: { type: 'string', description: 'Task _id (required)' },
    },
    required: ['id'],
  },
  {
    name: 'create_task',
    description: 'Create a new task in the current project.',
    properties: {
      name: { type: 'string', description: 'Task name (required)' },
      notes: { type: 'string', description: 'Notes: what the task involves and anything the team should know. Plain text.' },
      status: { type: 'string', enum: taskStatusesPublic, description: `Status. One of: ${taskStatusesPublic.join(', ')}. Defaults to Not Started.` },
      wbs: { type: 'string', description: 'WBS code (e.g., 1.1, 2.3.1)' },
      start: { type: 'string', description: 'Start date in ISO 8601 format (e.g., 2026-04-20). Leave out when it is not known: the task then has no date.' },
      end: { type: 'string', description: 'Due/end date in ISO 8601 format. Leave out when it is not known.' },
    },
    required: ['name'],
  },
  {
    name: 'update_task',
    description: 'Update an existing task by its ID.',
    properties: {
      id: { type: 'string', description: 'Task _id (required)' },
      name: { type: 'string', description: 'New name' },
      notes: { type: 'string', description: 'New notes, in plain text. They replace what is there and the team may have written in them: read them with get_task first and send back everything that should stay.' },
      status: { type: 'string', enum: taskStatusesPublic, description: `New status. One of: ${taskStatusesPublic.join(', ')}.` },
      wbs: { type: 'string', description: 'New WBS code' },
      start: { type: 'string', description: 'New start date (ISO 8601), or "TBD" to remove it' },
      end: { type: 'string', description: 'New due/end date (ISO 8601), or "TBD" to remove it' },
    },
    required: ['id'],
  },
  {
    name: 'delete_task',
    description: 'Permanently delete a task by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Task _id (required)' },
    },
    required: ['id'],
  },

  // ── ACTIVITIES ─────────────────────────────────────────────────────────
  {
    name: 'list_activities',
    description: 'List activities for the current project.',
    properties: {
      type: { type: 'string', enum: activityTypes, description: `Filter by activity type. One of: ${activityTypes.join(', ')}.` },
      status: { type: 'string', enum: activityStatuses, description: `Filter by status. One of: ${activityStatuses.join(', ')}.` },
      search: { type: 'string', description: 'Search by name (partial match)' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'get_activity',
    description: 'Fetch the full record for a single activity, INCLUDING the rich-text descriptionHtml. Use this before update_activity when you need to edit only part of the description (e.g., adjust one section of a Cx Plan) — read the current HTML, modify it, then send the modified full HTML back via update_activity.',
    properties: {
      id: { type: 'string', description: 'Activity _id (required)' },
    },
    required: ['id'],
  },
  {
    name: 'create_activity',
    description: 'Create a new activity (meeting, site visit, workshop, etc.) in the current project.',
    properties: {
      name: { type: 'string', description: 'Activity name (required)' },
      type: { type: 'string', enum: activityTypes, description: `Activity type. One of: ${activityTypes.join(', ')}. Defaults to Site Visit Review.` },
      status: { type: 'string', enum: activityStatuses, description: `Status. One of: ${activityStatuses.join(', ')} (lowercase). Defaults to draft.` },
      startDate: { type: 'string', description: 'Start date (ISO 8601). Leave out when it is not known: the activity then has no date.' },
      endDate: { type: 'string', description: 'End date (ISO 8601). Leave out when it is not known; it defaults to the start date.' },
      location: { type: 'string', description: 'Location or venue' },
      description: { type: 'string', description: 'Plain-text description. Will be wrapped in paragraphs and saved as rich-text HTML.' },
      descriptionHtml: { type: 'string', description: 'Rich-text description as HTML (e.g., <p>, <ul>, <strong>, <a>). Use this when you need formatting; otherwise pass description. The HTML is sanitised before save.' },
    },
    required: ['name'],
  },
  {
    name: 'update_activity',
    description: 'Update an existing activity by its ID.',
    properties: {
      id: { type: 'string', description: 'Activity _id (required)' },
      name: { type: 'string', description: 'New name' },
      type: { type: 'string', enum: activityTypes, description: `New type. One of: ${activityTypes.join(', ')}.` },
      status: { type: 'string', enum: activityStatuses, description: `New status. One of: ${activityStatuses.join(', ')} (lowercase).` },
      startDate: { type: 'string', description: 'New start date (ISO 8601), or "TBD" to remove it' },
      endDate: { type: 'string', description: 'New end date (ISO 8601), or "TBD" to remove it' },
      location: { type: 'string', description: 'New location' },
      description: { type: 'string', description: 'New plain-text description. Will be wrapped in paragraphs and saved as rich-text HTML, replacing the existing description.' },
      descriptionHtml: { type: 'string', description: 'New rich-text description as HTML, replacing the existing description. The HTML is sanitised before save. Prefer this when formatting matters.' },
    },
    required: ['id'],
  },
  {
    name: 'delete_activity',
    description: 'Permanently delete an activity by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Activity _id (required)' },
    },
    required: ['id'],
  },

  // ── EQUIPMENT ──────────────────────────────────────────────────────────
  {
    name: 'list_equipment',
    description: 'List equipment for the current project.',
    properties: {
      system: { type: 'string', description: 'Filter by system name (partial match)' },
      type: { type: 'string', description: 'Filter by equipment type (partial match)' },
      status: { type: 'string', enum: equipmentStatuses, description: `Filter by status. One of: ${equipmentStatuses.join(', ')}.` },
      search: { type: 'string', description: 'Search by tag, title, or name (partial match)' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'get_equipment',
    description: 'Read one equipment item: its fields plus an outline of its commissioning content — attribute keys/values, component tags, checklist sections (number, title, question count) and functional tests (number, name, step count). Use get_checklist_section / get_functional_test to read the questions or steps inside one section or test. Use this to check what exists before editing, and to verify your work.',
    properties: {
      id: { type: 'string', description: 'Equipment _id (required)' },
    },
    required: ['id'],
  },
  {
    name: 'create_equipment',
    description: 'Create one equipment item with core fields and optional attributes. For equipment that matches a template (AHUs, chillers, pumps, VAVs…), use create_equipment_from_template instead so it inherits the template\'s checklists and tests. Add content afterwards with the checklist / functional test / component tools.',
    properties: {
      tag: { type: 'string', description: 'Equipment tag/identifier (e.g., AHU-1). Required.' },
      title: { type: 'string', description: 'Equipment title/display name. Required.' },
      type: { type: 'string', description: 'Equipment type (e.g., Air Handler, Chiller, Boiler, Pump). Required.' },
      system: { type: 'string', description: 'System name (e.g., HVAC, Plumbing, Electrical)' },
      status: { type: 'string', enum: equipmentStatuses, description: `Status. One of: ${equipmentStatuses.join(', ')}. Defaults to Not Started.` },
      description: { type: 'string', description: 'Equipment description or notes' },
      spaceId: { type: 'string', description: 'Space _id to link this equipment to a building/floor/room' },
      location: { type: 'string', description: 'Free-text location (e.g., "Mechanical Room B-12", "Roof")' },
      templateId: { type: 'string', description: 'Template _id for reference only (no content copy). Use apply_template_to_equipment to copy template content.' },
      attributes: {
        type: 'array',
        description: 'Custom attributes as key/value pairs (e.g., Make=Trane, Serial Number=U96G42208). Each entry needs a key; value defaults to empty string.',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Attribute name' },
            value: { type: 'string', description: 'Attribute value' },
          },
          required: ['key'],
        },
      },
    },
    required: ['tag', 'title', 'type'],
  },
  {
    name: 'update_equipment',
    description: 'Update equipment core fields by ID. To fill in attribute values (e.g., Make, Serial Number), pass them in `attributes` — keys are upserted case-insensitively and attributes you do not mention are kept. To change checklists, functional tests or components use the dedicated content tools.',
    properties: {
      id: { type: 'string', description: 'Equipment _id (required)' },
      tag: { type: 'string', description: 'New tag' },
      title: { type: 'string', description: 'New title' },
      type: { type: 'string', description: 'New type' },
      system: { type: 'string', description: 'New system name' },
      status: { type: 'string', enum: equipmentStatuses, description: `New status. One of: ${equipmentStatuses.join(', ')}.` },
      description: { type: 'string', description: 'New description' },
      spaceId: { type: 'string', description: 'New Space _id link' },
      location: { type: 'string', description: 'New free-text location' },
      attributes: {
        type: 'array',
        description: 'Attributes to upsert by key. Case-insensitive key match against existing entries; existing key casing is preserved. Keys you do not mention are left untouched. Pass empty string to clear a value, or omit the entry to leave unchanged.',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Attribute name (matched case-insensitively)' },
            value: { type: 'string', description: 'New attribute value' },
          },
          required: ['key'],
        },
      },
    },
    required: ['id'],
  },
  {
    name: 'create_equipment_from_template',
    description: 'Create one or more NEW equipment items from a template in a single call. Each item gets a copy of the template\'s attributes, components, checklists and functional tests. Use one call for a whole group (e.g., VAV-1 … VAV-24 from the VAV template). Tags that already exist in the project are skipped and reported.',
    properties: {
      templateId: { type: 'string', description: 'Template _id to copy from (required)' },
      items: {
        type: 'array',
        description: 'The equipment to create (1–50). Each needs a tag; title defaults to the tag.',
        items: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: 'Equipment tag, e.g. AHU-1 (required)' },
            title: { type: 'string', description: 'Display title (defaults to the tag)' },
            spaceId: { type: 'string', description: 'Space _id to link to' },
            location: { type: 'string', description: 'Free-text location, e.g. "Roof"' },
            description: { type: 'string', description: 'Override the template description' },
            attributes: {
              type: 'array',
              description: 'Attribute values to fill in on this item, e.g. [{key:"Serial Number", value:"U96G42208"}]',
              items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key'] },
            },
          },
          required: ['tag'],
        },
      },
    },
    required: ['templateId', 'items'],
  },
  {
    name: 'apply_template_to_equipment',
    description: 'Add a template\'s content to EXISTING equipment. Additive and safe: checklist sections, functional tests and components the equipment does not already have (matched by title / name / tag) are added, missing attribute keys are added, and nothing already on the equipment — including recorded answers and results — is removed or overwritten.',
    properties: {
      templateId: { type: 'string', description: 'Template _id to copy from (required)' },
      equipmentIds: { type: 'array', items: { type: 'string' }, description: 'Equipment _ids to apply it to (1–50, required)' },
      linkTemplate: { type: 'boolean', description: 'Also record this template as the equipment\'s template (default true)' },
    },
    required: ['templateId', 'equipmentIds'],
  },
  {
    name: 'delete_equipment',
    description: 'Permanently delete equipment by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Equipment _id (required)' },
    },
    required: ['id'],
  },

  // ── ISSUES ─────────────────────────────────────────────────────────────
  {
    name: 'list_issues',
    description: 'List issues for the current project.',
    properties: {
      status: { type: 'string', enum: issueStatuses, description: `Filter by status. One of: ${issueStatuses.join(', ')}.` },
      severity: { type: 'string', enum: issueSeverities, description: `Filter by severity. One of: ${issueSeverities.join(', ')}.` },
      system: { type: 'string', description: 'Filter by system name (partial match)' },
      search: { type: 'string', description: 'Search by title or description' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'create_issue',
    description: 'Create a new issue in the current project.',
    properties: {
      title: { type: 'string', description: 'Issue title (required)' },
      description: { type: 'string', description: 'Issue description. Explain the problem clearly. Required.' },
      severity: { type: 'string', enum: issueSeverities, description: `Severity. One of: ${issueSeverities.join(', ')}. Defaults to Medium.` },
      type: { type: 'string', description: 'Issue type or category' },
      system: { type: 'string', description: 'Related system name' },
      assignedTo: { type: 'string', description: 'Name of person assigned to resolve' },
      dueDate: { type: 'string', description: 'Due date (ISO 8601)' },
    },
    required: ['title', 'description'],
  },
  {
    name: 'update_issue',
    description: 'Update an existing issue by its ID.',
    properties: {
      id: { type: 'string', description: 'Issue _id (required)' },
      title: { type: 'string', description: 'New title' },
      description: { type: 'string', description: 'New description' },
      status: { type: 'string', enum: issueStatuses, description: `New status. One of: ${issueStatuses.join(', ')}.` },
      severity: { type: 'string', enum: issueSeverities, description: `New severity. One of: ${issueSeverities.join(', ')}.` },
      assignedTo: { type: 'string', description: 'New assignee name' },
      resolution: { type: 'string', description: 'Resolution notes (provide when closing an issue)' },
    },
    required: ['id'],
  },
  {
    name: 'delete_issue',
    description: 'Permanently delete an issue by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Issue _id (required)' },
    },
    required: ['id'],
  },

  // ── SPACES ─────────────────────────────────────────────────────────────
  {
    name: 'list_spaces',
    description: 'List spaces (buildings, floors, rooms, areas) for the current project.',
    properties: {
      search: { type: 'string', description: 'Search by name or tag (partial match)' },
      parentSpace: { type: 'string', description: 'Filter by parent space _id. Use "root" for top-level spaces only.' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'create_space',
    description: 'Create a new space in the current project.',
    properties: {
      name: { type: 'string', description: 'Space name (required)' },
      tag: { type: 'string', description: 'Space tag/code (e.g., B1, F2, R301)' },
      type: { type: 'string', description: 'Space type: Building, Floor, Room, Area, Zone' },
      parentSpace: { type: 'string', description: 'Parent space _id (for nested spaces, e.g., a room inside a floor)' },
    },
    required: ['name'],
  },
  {
    name: 'update_space',
    description: 'Update a space by its ID.',
    properties: {
      id: { type: 'string', description: 'Space _id (required)' },
      name: { type: 'string', description: 'New name' },
      tag: { type: 'string', description: 'New tag' },
      type: { type: 'string', description: 'New type' },
    },
    required: ['id'],
  },
  {
    name: 'delete_space',
    description: 'Permanently delete a space by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Space _id (required)' },
    },
    required: ['id'],
  },

  // ── TEMPLATES ──────────────────────────────────────────────────────────
  {
    name: 'list_templates',
    description: 'List equipment templates for the current project.',
    properties: {
      type: { type: 'string', description: 'Filter by equipment type (partial match)' },
      system: { type: 'string', description: 'Filter by system name (partial match)' },
      search: { type: 'string', description: 'Search by tag or title' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'get_template',
    description: 'Read one template: its fields plus an outline of its content — attribute keys, component tags, checklist sections (number, title, question count) and functional tests (number, name, step count). Use get_checklist_section / get_functional_test for the detail inside one section or test.',
    properties: {
      id: { type: 'string', description: 'Template _id (required)' },
    },
    required: ['id'],
  },
  {
    name: 'create_template',
    description: 'Create a new equipment template with its core fields, attributes and components. Then add its checklist sections and functional tests with add_checklist_section and add_functional_test — one section or test per call, several calls in parallel in the same turn. For common equipment, prefer create_template_from_preset.',
    properties: {
      tag: { type: 'string', description: 'Template tag/identifier (required)' },
      title: { type: 'string', description: 'Template title (required)' },
      type: { type: 'string', description: 'Equipment type this template covers (required)' },
      system: { type: 'string', description: 'System name (e.g., HVAC, Plumbing, Electrical)' },
      description: { type: 'string', description: 'Description of the equipment and commissioning scope' },
      attributes: {
        type: 'array',
        description: 'Nameplate and design parameters, e.g. [{key:"Airflow (CFM)", value:""}, {key:"Motor HP"}]. Values usually blank on a template.',
        items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key'] },
      },
      components: {
        type: 'array',
        description: 'Sub-components, e.g. supply fan, CHW coil, VFD, dampers.',
        items: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: 'Component tag, e.g. SF-1' },
            type: { type: 'string', description: 'Component type, e.g. Fan, Coil, Damper, VFD' },
            title: { type: 'string', description: 'Display name' },
            attributes: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key'] } },
          },
        },
      },
    },
    required: ['tag', 'title', 'type'],
  },
  {
    name: 'update_template',
    description: 'Update a template\'s core fields by ID. To change its attributes, components, checklists or functional tests use the dedicated content tools (set_attributes, upsert_components, add_checklist_section, update_functional_test, …).',
    properties: {
      id: { type: 'string', description: 'Template _id (required)' },
      tag: { type: 'string', description: 'New tag' },
      title: { type: 'string', description: 'New title' },
      type: { type: 'string', description: 'New type' },
      system: { type: 'string', description: 'New system' },
      description: { type: 'string', description: 'New description' },
    },
    required: ['id'],
  },
  {
    name: 'delete_template',
    description: 'Permanently delete a template by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'Template _id (required)' },
    },
    required: ['id'],
  },

  // ── SYSTEMS ────────────────────────────────────────────────────────────
  {
    name: 'list_systems',
    description: 'List systems for the current project.',
    properties: {
      type: { type: 'string', description: 'Filter by system type (partial match)' },
      search: { type: 'string', description: 'Search by name or tag (partial match)' },
      limit: { type: 'number', description: 'Max results (default 20, max 50)' },
    },
    required: [],
  },
  {
    name: 'create_system',
    description: 'Create a new system in the current project.',
    properties: {
      name: { type: 'string', description: 'System name (required)' },
      tag: { type: 'string', description: 'System tag/code (e.g., MECH-01, ELEC-02)' },
      type: { type: 'string', description: 'System type (e.g., Mechanical, Electrical, Plumbing, BAS, Fire Alarm, Life Safety)' },
      description: { type: 'string', description: 'Description of this system' },
    },
    required: ['name'],
  },
  {
    name: 'update_system',
    description: 'Update a system by its ID.',
    properties: {
      id: { type: 'string', description: 'System _id (required)' },
      name: { type: 'string', description: 'New name' },
      tag: { type: 'string', description: 'New tag' },
      type: { type: 'string', description: 'New type' },
      description: { type: 'string', description: 'New description' },
    },
    required: ['id'],
  },
  {
    name: 'delete_system',
    description: 'Permanently delete a system by ID. Always ask the user to confirm before calling this.',
    properties: {
      id: { type: 'string', description: 'System _id (required)' },
    },
    required: ['id'],
  },

  // ── COMMISSIONING CONTENT (shared by templates and equipment) ──────────
  // Small, single-purpose edits. record_type + id pick the record.
  {
    name: 'add_checklist_section',
    description: 'Add ONE checklist section (with its questions) to a template or an equipment item. To build a full checklist, call this once per section — issue several calls in the same turn.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'], description: 'Which kind of record to edit' },
      id: { type: 'string', description: 'The template or equipment _id' },
      title: { type: 'string', description: 'Section title, e.g. "Installation Verification" (required)' },
      type: { type: 'string', description: 'Checklist type, e.g. Prefunctional, Installation, Startup' },
      responsible: { type: 'string', description: 'Responsible party, e.g. Mechanical, Controls, Electrical' },
      notes: { type: 'string', description: 'Section notes' },
      questions: { type: 'array', items: { type: 'string' }, description: 'The checklist items, one string each, e.g. "Filters installed, correct size and MERV rating"' },
    },
    required: ['record_type', 'id', 'title', 'questions'],
  },
  {
    name: 'update_checklist_section',
    description: 'Change one existing checklist section on a template or equipment item: rename it, add questions, edit or remove specific questions, or replace the whole question list. Recorded answers on questions that are kept are preserved.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string', description: 'The template or equipment _id' },
      section_number: { type: 'string', description: 'Section number (or exact title) to change' },
      title: { type: 'string' },
      type: { type: 'string' },
      responsible: { type: 'string' },
      notes: { type: 'string' },
      add_questions: { type: 'array', items: { type: 'string' }, description: 'Questions to append' },
      edit_questions: {
        type: 'array',
        description: 'Reword specific questions: [{number, question_text}]',
        items: { type: 'object', properties: { number: { type: 'number' }, question_text: { type: 'string' }, notes: { type: 'string' } }, required: ['number'] },
      },
      remove_question_numbers: { type: 'array', items: { type: 'number' }, description: 'Question numbers to delete' },
      replace_questions: { type: 'array', items: { type: 'string' }, description: 'Replace the whole question list with these' },
    },
    required: ['record_type', 'id', 'section_number'],
  },
  {
    name: 'remove_checklist_section',
    description: 'Delete one checklist section from a template or equipment item. On equipment this also deletes any answers recorded in it — confirm with the user first.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      section_number: { type: 'string', description: 'Section number (or exact title)' },
    },
    required: ['record_type', 'id', 'section_number'],
  },
  {
    name: 'get_checklist_section',
    description: 'Read the questions (and any recorded answers) in one checklist section of a template or equipment item.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      section_number: { type: 'string', description: 'Section number (or exact title)' },
    },
    required: ['record_type', 'id', 'section_number'],
  },
  {
    name: 'add_functional_test',
    description: 'Add ONE functional performance test to a template or equipment item. kind "sequence" (the usual choice) is for control-sequence tests — Cooling Mode, Economizer, Freeze Protection, Occupied/Unoccupied — given as ordered steps. kind "standard" is for tabular points/sensor verification given as columns + table_rows. Call once per test; issue several calls in the same turn.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string', description: 'The template or equipment _id' },
      name: { type: 'string', description: 'Test name, e.g. "Cooling Mode Operation" (required)' },
      kind: { type: 'string', enum: ['sequence', 'standard'], description: 'sequence = ordered steps; standard = points table' },
      description: { type: 'string', description: 'Objective and preconditions' },
      number: { type: 'string', description: 'Optional test number; defaults to the next FPT-n' },
      steps: {
        type: 'array',
        description: 'For kind "sequence": ordered steps',
        items: { type: 'object', properties: { step: { type: 'string', description: 'Action to perform' }, expected: { type: 'string', description: 'Expected result / acceptance criterion' } }, required: ['step'] },
      },
      columns: { type: 'array', items: { type: 'string' }, description: 'For kind "standard": column headers. Default ["System Point","BAS","Field","Offset","Pass"]' },
      table_rows: { type: 'array', items: { type: 'object' }, description: 'For kind "standard": rows keyed by column header, e.g. {"System Point":"Supply Air Temp","BAS":"55°F"}' },
    },
    required: ['record_type', 'id', 'name', 'kind'],
  },
  {
    name: 'update_functional_test',
    description: 'Change one existing functional test on a template or equipment item: rename it, edit its description, append steps, or replace its steps (sequence) / rows (standard).',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      test_number: { type: 'string', description: 'Test number (e.g. FPT-2) or exact name' },
      name: { type: 'string' },
      description: { type: 'string' },
      notes: { type: 'string' },
      add_steps: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, expected: { type: 'string' } }, required: ['step'] } },
      replace_steps: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, expected: { type: 'string' } }, required: ['step'] } },
      add_table_rows: { type: 'array', items: { type: 'object' } },
      replace_table_rows: { type: 'array', items: { type: 'object' } },
    },
    required: ['record_type', 'id', 'test_number'],
  },
  {
    name: 'remove_functional_test',
    description: 'Delete one functional test from a template or equipment item. On equipment this also deletes recorded results — confirm with the user first.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      test_number: { type: 'string', description: 'Test number (e.g. FPT-2) or exact name' },
    },
    required: ['record_type', 'id', 'test_number'],
  },
  {
    name: 'get_functional_test',
    description: 'Read the steps (or table rows) and any recorded results of one functional test on a template or equipment item.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      test_number: { type: 'string', description: 'Test number (e.g. FPT-2) or exact name' },
    },
    required: ['record_type', 'id', 'test_number'],
  },
  {
    name: 'upsert_components',
    description: 'Add or update components (sub-equipment such as fans, coils, VFDs, dampers) on a template or equipment item. Matched by tag (or title): existing ones are updated, new ones added, others left alone.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      components: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: 'Component tag, e.g. SF-1' },
            type: { type: 'string', description: 'e.g. Fan, Coil, Damper, VFD, Sensor' },
            title: { type: 'string' },
            status: { type: 'string' },
            notes: { type: 'string' },
            attributes: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key'] } },
          },
        },
      },
    },
    required: ['record_type', 'id', 'components'],
  },
  {
    name: 'remove_components',
    description: 'Remove components from a template or equipment item by tag (or title).',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['record_type', 'id', 'tags'],
  },
  {
    name: 'set_attributes',
    description: 'Add, update or remove attributes (nameplate data, design parameters) on a template or equipment item. Keys are matched case-insensitively; attributes you do not mention are kept.',
    properties: {
      record_type: { type: 'string', enum: ['template', 'equipment'] },
      id: { type: 'string' },
      attributes: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key'] }, description: 'Attributes to add or update' },
      remove_keys: { type: 'array', items: { type: 'string' }, description: 'Attribute keys to delete' },
    },
    required: ['record_type', 'id'],
  },

  // ── TEMPLATE PRESETS ───────────────────────────────────────────────────
  {
    name: 'list_template_presets',
    description: 'List the built-in preset commissioning templates for common equipment types (AHU/RTU, VAV/PIU terminal unit, air-cooled chiller, centrifugal chiller, cooling tower, base-mounted pump, exhaust fan, unit heater, boiler, split system AC). Use this to find a preset key, then call create_template_from_preset.',
    properties: {},
    required: [],
  },
  {
    name: 'create_template_from_preset',
    description: 'Create a project template by cloning a built-in preset (attributes, checklists and functional tests included, all ready-made). PREFER THIS over create_template for common equipment — it produces clean content with no duplicated/repeated items. Call list_template_presets first to get the preset key.',
    properties: {
      presetKey: { type: 'string', description: 'Preset key from list_template_presets (e.g., "ahu_rtu", "boiler", "centrifugal_chiller", "base_mounted_pump"). Required.' },
      tag: { type: 'string', description: 'Optional tag override for the new template (defaults to the preset tag).' },
      title: { type: 'string', description: 'Optional title override (defaults to the preset title).' },
      system: { type: 'string', description: 'Optional system override (defaults to the preset system, usually HVAC).' },
    },
    required: ['presetKey'],
  },
]

// ---------------------------------------------------------------------------
// Provider-specific format converters
// ---------------------------------------------------------------------------

function getClaudeTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: { type: 'object', properties: t.properties, required: t.required },
  }))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return a short human-readable label for a tool result (used in the chat's step list). */
function getToolLabel(toolName) {
  const labels = {
    get_project_summary: 'Project summary',
    list_tasks: 'Listed tasks', get_task: 'Read task', create_task: 'Created task', update_task: 'Updated task', delete_task: 'Deleted task',
    list_activities: 'Listed activities', get_activity: 'Read activity', create_activity: 'Created activity', update_activity: 'Updated activity', delete_activity: 'Deleted activity',
    list_equipment: 'Listed equipment', get_equipment: 'Read equipment', create_equipment: 'Created equipment', update_equipment: 'Updated equipment', delete_equipment: 'Deleted equipment',
    create_equipment_from_template: 'Created equipment from template', apply_template_to_equipment: 'Applied template to equipment',
    list_issues: 'Listed issues', create_issue: 'Created issue', update_issue: 'Updated issue', delete_issue: 'Deleted issue',
    list_spaces: 'Listed spaces', create_space: 'Created space', update_space: 'Updated space', delete_space: 'Deleted space',
    list_templates: 'Listed templates', get_template: 'Read template', create_template: 'Created template', update_template: 'Updated template', delete_template: 'Deleted template',
    list_template_presets: 'Listed template presets', create_template_from_preset: 'Created template from preset',
    list_systems: 'Listed systems', create_system: 'Created system', update_system: 'Updated system', delete_system: 'Deleted system',
    add_checklist_section: 'Added checklist section', update_checklist_section: 'Updated checklist section', remove_checklist_section: 'Removed checklist section', get_checklist_section: 'Read checklist section',
    add_functional_test: 'Added functional test', update_functional_test: 'Updated functional test', remove_functional_test: 'Removed functional test', get_functional_test: 'Read functional test',
    upsert_components: 'Updated components', remove_components: 'Removed components', set_attributes: 'Updated attributes',
  }
  return labels[toolName] || toolName
}

// Tools that edit a template or equipment item named by record_type.
const CONTENT_TOOLS = new Set([
  'add_checklist_section', 'update_checklist_section', 'remove_checklist_section', 'get_checklist_section',
  'add_functional_test', 'update_functional_test', 'remove_functional_test', 'get_functional_test',
  'upsert_components', 'remove_components', 'set_attributes',
])

/** Pick a display name for a record */
function getRecordName(record) {
  if (!record) return null
  return record.name || record.title || record.tag || null
}

// ---------------------------------------------------------------------------
// Content helpers (templates + equipment)
// ---------------------------------------------------------------------------

const CONTENT_MODELS = { template: () => Template, equipment: () => Equipment }

function pickFields(record, fields) {
  const out = {}
  for (const f of fields) {
    if (record && record[f] !== undefined && record[f] !== null && record[f] !== '') out[f] = record[f]
  }
  return out
}

function resolveContentTarget(input) {
  const kind = String(input.record_type || '').toLowerCase()
  if (!CONTENT_MODELS[kind]) return { error: 'record_type must be "template" or "equipment"' }
  if (!input.id || !isObjectId(input.id)) return { error: `Valid ${kind} id is required` }
  return { kind, Model: CONTENT_MODELS[kind]() }
}

// Load one template/equipment, apply a pure content operation, save only the
// fields it changed, and answer with a compact summary.
async function editContent(input, { projectId, access }, apply) {
  const t = resolveContentTarget(input)
  if (t.error) return { success: false, error: t.error }
  const doc = await t.Model.findOne({ _id: input.id, projectId }).lean()
  if (!doc) return { success: false, error: `No ${t.kind} with id ${input.id} in this project` }
  let out
  try {
    out = apply(doc)
  } catch (e) {
    if (e instanceof content.ContentError) return { success: false, error: e.message }
    throw e
  }
  if (access && t.kind === 'equipment' && out.set.checklists) {
    const problem = checklistWriteProblem(access.user, access.project, doc.checklists, out.set.checklists)
    if (problem) return { success: false, error: problem }
  }
  const updated = await t.Model.findOneAndUpdate({ _id: input.id, projectId }, { $set: out.set }, { new: true }).lean()
  if (updated) await logUpdated(t.kind === 'equipment' ? 'equipment' : 'templates', doc, updated, access && access.user, BY_AGENT)
  return {
    success: true,
    recordType: t.kind,
    record: pickFields(updated, ['_id', 'tag', 'title', 'type']),
    change: out.change,
    content: content.contentCounts(updated),
  }
}

/** An equipment item or system without the checklists or tests this person may not see. */
async function seenBy(access, kind, record) {
  if (!access) return record
  return (await contentFilter(access.user, access.project, kind, access.can))(record)
}

async function readContent(input, projectId, read) {
  const t = resolveContentTarget(input)
  if (t.error) return { success: false, error: t.error }
  const doc = await t.Model.findOne({ _id: input.id, projectId }).lean()
  if (!doc) return { success: false, error: `No ${t.kind} with id ${input.id} in this project` }
  try {
    return { success: true, recordType: t.kind, record: pickFields(doc, ['_id', 'tag', 'title']), ...read(doc) }
  } catch (e) {
    if (e instanceof content.ContentError) return { success: false, error: e.message }
    throw e
  }
}

function buildEquipmentFromTemplate(template, projectId, item) {
  const copy = (v) => (Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : [])
  const tag = str(item.tag, 80).trim()
  const doc = {
    projectId,
    tag,
    title: str(item.title || tag, 160),
    type: str(template.type || '', 120),
    system: str(template.system || '', 120),
    status: 'Not Started',
    description: str(item.description !== undefined ? item.description : template.description, 2000),
    location: str(item.location, 200),
    template: template._id,
    attributes: content.setAttributes(copy(template.attributes), item.attributes),
    components: copy(template.components).map((c) => (c && !c.id ? { ...c, id: crypto.randomUUID() } : c)),
    checklists: copy(template.checklists),
    functionalTests: normalizeFunctionalTests(copy(template.functionalTests)),
  }
  if (item.spaceId && isObjectId(item.spaceId)) doc.spaceId = item.spaceId
  return doc
}

// Add template content the equipment lacks; never remove or overwrite what is
// already there (recorded answers and results belong to the equipment).
function additiveTemplateMerge(template, eq) {
  const copy = (v) => (Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : [])
  const n = (v) => String(v == null ? '' : v).trim().toLowerCase()
  const sections = copy(eq.checklists)
  const haveSections = new Set(sections.map((s) => n(s && s.title)))
  let sectionsAdded = 0
  for (const s of copy(template.checklists)) {
    if (!s || haveSections.has(n(s.title))) continue
    sections.push({ ...s, number: sections.length + 1 })
    haveSections.add(n(s.title))
    sectionsAdded++
  }
  const tests = copy(eq.functionalTests)
  const haveTests = new Set(tests.map((t) => n(t && t.name)))
  let testsAdded = 0
  for (const t of normalizeFunctionalTests(copy(template.functionalTests))) {
    if (haveTests.has(n(t.name))) continue
    tests.push(t)
    haveTests.add(n(t.name))
    testsAdded++
  }
  const comps = copy(eq.components)
  const compKey = (c) => n(c && c.tag) || n(c && c.title)
  const haveComps = new Set(comps.map(compKey))
  let componentsAdded = 0
  for (const c of copy(template.components)) {
    if (!c || haveComps.has(compKey(c))) continue
    comps.push(c.id ? c : { ...c, id: crypto.randomUUID() })
    haveComps.add(compKey(c))
    componentsAdded++
  }
  const attributes = mergeAttributeKeys(template.attributes, eq.attributes)
  return {
    set: { checklists: sections, functionalTests: tests, components: comps, attributes },
    added: {
      checklistSections: sectionsAdded,
      functionalTests: testsAdded,
      components: componentsAdded,
      attributes: attributes.length - (Array.isArray(eq.attributes) ? eq.attributes.length : 0),
    },
  }
}

// ---------------------------------------------------------------------------
// What the MODEL reads back from a tool call. The UI still gets the full
// result (for links and cards), but the model gets a compact view — full
// records with every checklist question and test step were being re-sent on
// every later step of a build, making each step slower and costlier.
// ---------------------------------------------------------------------------

const SUMMARY_FIELDS = ['_id', 'tag', 'taskId', 'number', 'name', 'title', 'type', 'status', 'severity', 'system', 'wbs', 'parentSpace', 'spaceId', 'location']

function compactForModel(toolName, result) {
  if (!result || typeof result !== 'object') return result
  if (!result.success) return { success: false, error: result.error || 'failed' }
  // These are read to edit a text in place: keep them whole.
  if (toolName === 'get_activity' || toolName === 'get_task') return result
  const out = { success: true }
  for (const [k, v] of Object.entries(result)) {
    if (k === 'success') continue
    if (k === 'record' && v && typeof v === 'object') {
      out.record = pickFields(v, SUMMARY_FIELDS)
      if (Array.isArray(v.checklists) || Array.isArray(v.functionalTests)) out.content = content.contentCounts(v)
    } else {
      out[k] = v
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Tool executor
// ---------------------------------------------------------------------------

// Other people's drafts don't exist for the person asking.
function activitiesSeenBy(access) {
  return access ? visibleActivities(access.user, access.project) : {}
}

const COUNTS = {
  spaces: (projectId) => Space.countDocuments({ project: projectId }),
  systems: (projectId) => System.countDocuments({ projectId }),
  templates: (projectId) => Template.countDocuments({ projectId }),
  equipment: (projectId) => Equipment.countDocuments({ projectId }),
  tasks: (projectId) => Task.countDocuments({ projectId, deleted: { $ne: true } }),
  activities: (projectId, access) => Activity.countDocuments({ projectId, ...activitiesSeenBy(access) }),
  issues: (projectId) => Issue.countDocuments({ projectId }),
}

function countKind(kind, projectId, access) {
  return COUNTS[kind](projectId, access)
}

// Tools that add one record, and its kind. create_equipment_from_template adds
// several, so it checks for itself.
const CREATES = {
  create_task: 'tasks',
  create_activity: 'activities',
  create_equipment: 'equipment',
  create_issue: 'issues',
  create_space: 'spaces',
  create_system: 'systems',
  create_template: 'templates',
  create_template_from_preset: 'templates',
}

/** How many records of each kind the project has; with `access`, only the kinds the person may see. */
async function countRecords(projectId, access) {
  const entries = await Promise.all(Object.keys(COUNTS).map(async (kind) => (
    !access || await access.can(`${kind}.read`) ? [kind, await countKind(kind, projectId, access)] : null
  )))
  return Object.fromEntries(entries.filter(Boolean))
}

// Does no permission checks of its own: the runner calls toolProblem()
// (agentPermissions) first. Seeds and tests may call it directly.
async function executeTool(toolName, toolInput, context) {
  const { projectId } = context
  const by = context.access && context.access.user
  if (!projectId) return { success: false, error: 'No project context available' }

  const input = toolInput || {}
  const limit = Math.min(50, Math.max(1, parseInt(input.limit) || 20))

  // Without `takeRoom` (seeds, tests) plan limits don't apply.
  const planProblem = (kind, wanted) => (context.takeRoom ? context.takeRoom(kind, wanted) : '')

  try {
    if (CREATES[toolName]) {
      const full = await planProblem(CREATES[toolName], 1)
      if (full) return { success: false, error: full }
    }
    switch (toolName) {

      // ── PROJECT OVERVIEW ────────────────────────────────────────────
      case 'get_project_summary': {
        return { success: true, record: await countRecords(projectId, context.access) }
      }

      // ── TASKS ────────────────────────────────────────────────────────
      case 'list_tasks': {
        const q = { projectId, deleted: { $ne: true } }
        if (input.status) q.status = input.status
        if (input.search) q.$or = ['name', 'notes'].map((f) => ({ [f]: { $regex: str(input.search, 100), $options: 'i' } }))
        const tasks = await Task.find(q).select('_id taskId name status wbs start end').sort({ wbs: 1, createdAt: -1 }).limit(limit).lean()
        return { success: true, count: tasks.length, records: tasks }
      }
      case 'get_task': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const task = await Task.findOne({ _id: input.id, projectId, deleted: { $ne: true } })
          .select('taskId name notes status percentComplete wbs start end duration dependencies tags activityId').lean()
        if (!task) return { success: false, error: 'Task not found in this project' }
        return { success: true, record: task }
      }
      case 'create_task': {
        if (!input.name) return { success: false, error: 'name is required' }
        const dates = readTaskDates(input)
        const task = new Task({
          projectId,
          name: str(input.name, 200),
          notes: str(input.notes, 50_000),
          status: input.status || 'Not Started',
          wbs: input.wbs ? str(input.wbs, 20) : undefined,
          ...dates,
        })
        task.$locals.undated = !dates.start
        await task.save()
        await logCreated('tasks', task, by, BY_AGENT)
        return { success: true, record: task.toObject() }
      }
      case 'update_task': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Task.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Task not found in this project' }
        const fields = {}
        if (input.name) fields.name = str(input.name, 200)
        if (input.notes !== undefined) fields.notes = str(input.notes, 50_000)
        if (input.status) fields.status = input.status
        if (input.wbs) fields.wbs = str(input.wbs, 20)
        Object.assign(fields, readTaskDates(input))
        const updated = await Task.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('tasks', existing, updated, by, BY_AGENT)
        return { success: true, record: updated }
      }
      case 'delete_task': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Task.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Task not found in this project' }
        await Task.findByIdAndDelete(input.id)
        await logDeleted('tasks', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.name, id: input.id }
      }

      // ── ACTIVITIES ───────────────────────────────────────────────────
      case 'list_activities': {
        const q = { projectId, ...activitiesSeenBy(context.access) }
        if (input.type) q.type = { $regex: str(input.type, 100), $options: 'i' }
        if (input.status) q.status = input.status
        if (input.search) q.name = { $regex: str(input.search, 100), $options: 'i' }
        const items = await Activity.find(q).select('_id name type status startDate endDate').sort({ startDate: -1 }).limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'get_activity': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const item = await Activity.findOne({ _id: input.id, projectId, ...activitiesSeenBy(context.access) }).lean()
        if (!item) return { success: false, error: 'Activity not found in this project' }
        return { success: true, record: item }
      }
      case 'create_activity': {
        if (!input.name) return { success: false, error: 'name is required' }
        const { startDate = null, endDate = startDate } = readDates(input, ['startDate', 'endDate'])
        const doc = {
          projectId,
          name: str(input.name, 200),
          type: str(input.type || 'Site Visit Review', 100),
          status: str(input.status || 'draft', 40).toLowerCase(),
          startDate,
          endDate,
          // Only its author and the project's admins see a draft.
          createdBy: (context.access && context.access.user && context.access.user._id) || null,
          location: str(input.location, 200),
        }
        const html = resolveDescriptionHtml(input)
        if (html !== undefined) doc.descriptionHtml = html
        const item = await Activity.create(doc)
        await logCreated('activities', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_activity': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Activity.findOne({ _id: input.id, projectId, ...activitiesSeenBy(context.access) }).lean()
        if (!existing) return { success: false, error: 'Activity not found in this project' }
        const fields = { updatedAt: new Date() }
        if (input.name) fields.name = str(input.name, 200)
        if (input.type) fields.type = str(input.type, 100)
        if (input.status) fields.status = input.status
        Object.assign(fields, readDates(input, ['startDate', 'endDate']))
        if (input.location !== undefined) fields.location = str(input.location, 200)
        const html = resolveDescriptionHtml(input)
        if (html !== undefined) fields.descriptionHtml = html
        const updated = await Activity.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('activities', existing, updated, by, BY_AGENT)
        return { success: true, record: updated }
      }
      case 'delete_activity': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Activity.findOne({ _id: input.id, projectId, ...activitiesSeenBy(context.access) }).lean()
        if (!existing) return { success: false, error: 'Activity not found in this project' }
        await Activity.findByIdAndDelete(input.id)
        await logDeleted('activities', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.name, id: input.id }
      }

      // ── EQUIPMENT ────────────────────────────────────────────────────
      case 'list_equipment': {
        const q = { projectId }
        if (input.system) q.system = { $regex: str(input.system, 100), $options: 'i' }
        if (input.type) q.type = { $regex: str(input.type, 100), $options: 'i' }
        if (input.status) q.status = input.status
        if (input.search) {
          const re = { $regex: str(input.search, 100), $options: 'i' }
          // Equipment has `tag` and `title` — `name` is not a declared field
          // on the schema, so previous search attempts against it matched
          // nothing.
          q.$or = [{ tag: re }, { title: re }]
        }
        const items = await Equipment.find(q).select('_id tag title type system status').limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'get_equipment': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const found = await Equipment.findOne({ _id: input.id, projectId }).lean()
        if (!found) return { success: false, error: 'Equipment not found in this project' }
        const item = await seenBy(context.access, 'equipment', found)
        return {
          success: true,
          record: pickFields(item, ['_id', 'tag', 'title', 'type', 'system', 'status', 'location', 'spaceId', 'template', 'description']),
          ...(item.hiddenContent ? { hiddenFromThisPerson: item.hiddenContent } : {}),
          content: content.contentCounts(item),
          outline: content.contentOutline(item),
        }
      }
      case 'create_equipment': {
        if (!input.tag) return { success: false, error: 'tag is required' }
        if (!input.title) return { success: false, error: 'title is required' }
        if (!input.type) return { success: false, error: 'type is required' }
        const doc = {
          projectId,
          tag: str(input.tag, 80),
          title: str(input.title, 160),
          type: str(input.type, 120),
          system: str(input.system, 120),
          status: input.status || 'Not Started',
          description: str(input.description, 2000),
          location: str(input.location, 200),
        }
        if (input.spaceId && isObjectId(input.spaceId)) doc.spaceId = input.spaceId
        if (input.templateId && isObjectId(input.templateId)) doc.template = input.templateId
        const initialAttrs = mergeAttributes([], input.attributes)
        if (initialAttrs) doc.attributes = initialAttrs
        const item = await Equipment.create(doc)
        await logCreated('equipment', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_equipment': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Equipment.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Equipment not found in this project' }
        const fields = {}
        if (input.tag) fields.tag = str(input.tag, 80)
        if (input.title) fields.title = str(input.title, 160)
        if (input.type) fields.type = str(input.type, 120)
        if (input.system !== undefined) fields.system = str(input.system, 120)
        if (input.status) fields.status = input.status
        if (input.description !== undefined) fields.description = str(input.description, 2000)
        if (input.location !== undefined) fields.location = str(input.location, 200)
        if (input.spaceId !== undefined) {
          fields.spaceId = (input.spaceId && isObjectId(input.spaceId)) ? input.spaceId : null
        }
        const mergedAttrs = mergeAttributes(existing.attributes, input.attributes)
        if (mergedAttrs) fields.attributes = mergedAttrs
        const updated = await Equipment.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('equipment', existing, updated, by, BY_AGENT)
        return { success: true, record: await seenBy(context.access, 'equipment', updated) }
      }
      case 'create_equipment_from_template': {
        if (!input.templateId || !isObjectId(input.templateId)) return { success: false, error: 'Valid templateId is required' }
        const items = Array.isArray(input.items) ? input.items.filter((it) => it && String(it.tag || '').trim()) : []
        if (!items.length) return { success: false, error: 'items must list at least one equipment tag' }
        if (items.length > 50) return { success: false, error: 'At most 50 items per call — split the batch' }
        const template = await Template.findOne({ _id: input.templateId, projectId }).lean()
        if (!template) return { success: false, error: 'Template not found in this project' }
        const tags = items.map((it) => str(it.tag, 80).trim())
        const existing = await Equipment.find({ projectId, tag: { $in: tags } }).select('_id tag').lean()
        const taken = new Map(existing.map((e) => [String(e.tag).toLowerCase(), e]))
        const fresh = new Set(tags.map((t) => t.toLowerCase()).filter((t) => !taken.has(t)))
        const full = fresh.size ? await planProblem('equipment', fresh.size) : ''
        if (full) return { success: false, error: full }
        const created = []
        const skipped = []
        for (const it of items) {
          const tag = str(it.tag, 80).trim()
          if (taken.has(tag.toLowerCase())) {
            skipped.push({ tag, reason: 'tag already exists', _id: taken.get(tag.toLowerCase())._id })
            continue
          }
          const doc = buildEquipmentFromTemplate(template, projectId, it)
          // eslint-disable-next-line no-await-in-loop
          const eq = await Equipment.create(doc)
          await logCreated('equipment', eq, by, BY_AGENT) // eslint-disable-line no-await-in-loop
          taken.set(tag.toLowerCase(), eq)
          created.push({ _id: eq._id, tag: eq.tag, title: eq.title })
        }
        return {
          success: created.length > 0 || skipped.length > 0,
          name: `${created.length} from ${template.title || template.tag}`,
          count: created.length,
          records: created,
          record: created.length === 1 ? created[0] : null,
          skipped,
          template: { _id: template._id, title: template.title || template.tag, content: content.contentCounts(template) },
        }
      }
      case 'apply_template_to_equipment': {
        if (!input.templateId || !isObjectId(input.templateId)) return { success: false, error: 'Valid templateId is required' }
        const ids = (Array.isArray(input.equipmentIds) ? input.equipmentIds : []).filter(isObjectId)
        if (!ids.length) return { success: false, error: 'equipmentIds must list at least one valid equipment _id' }
        if (ids.length > 50) return { success: false, error: 'At most 50 equipment per call — split the batch' }
        const template = await Template.findOne({ _id: input.templateId, projectId }).lean()
        if (!template) return { success: false, error: 'Template not found in this project' }
        const equipment = await Equipment.find({ _id: { $in: ids }, projectId }).lean()
        const results = []
        for (const eq of equipment) {
          const { set, added } = additiveTemplateMerge(template, eq)
          if (input.linkTemplate !== false) set.template = template._id
          // eslint-disable-next-line no-await-in-loop
          const updated = await Equipment.findOneAndUpdate({ _id: eq._id, projectId }, { $set: set }, { new: true }).lean()
          if (updated) await logUpdated('equipment', eq, updated, by, BY_AGENT) // eslint-disable-line no-await-in-loop
          results.push({ _id: eq._id, tag: eq.tag, added })
        }
        const missing = ids.filter((id) => !equipment.some((e) => String(e._id) === String(id)))
        return {
          success: results.length > 0,
          name: `${template.title || template.tag} → ${results.length} equipment`,
          count: results.length,
          records: results.map((r) => ({ _id: r._id, tag: r.tag })),
          record: results.length === 1 ? { _id: results[0]._id, tag: results[0].tag } : null,
          applied: results,
          ...(missing.length ? { notFound: missing } : {}),
          ...(results.length ? {} : { error: 'None of the equipment ids were found in this project' }),
        }
      }
      case 'delete_equipment': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Equipment.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Equipment not found in this project' }
        await Equipment.findByIdAndDelete(input.id)
        await logDeleted('equipment', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.title || existing.tag, id: input.id }
      }

      // ── ISSUES ───────────────────────────────────────────────────────
      case 'list_issues': {
        const q = { projectId }
        if (input.status) q.status = input.status
        if (input.severity) q.severity = input.severity
        if (input.system) q.system = { $regex: str(input.system, 100), $options: 'i' }
        if (input.search) {
          const re = { $regex: str(input.search, 100), $options: 'i' }
          q.$or = [{ title: re }, { description: re }]
        }
        const items = await Issue.find(q).select('_id tag title status severity system assignedTo').sort({ createdAt: -1 }).limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'create_issue': {
        if (!input.title) return { success: false, error: 'title is required' }
        if (!input.description) return { success: false, error: 'description is required' }
        const item = await Issue.create({
          projectId,
          title: str(input.title, 200),
          description: str(input.description, 5000),
          severity: input.severity || 'Medium',
          type: str(input.type, 100),
          system: str(input.system, 120),
          assignedTo: str(input.assignedTo, 100),
          dueDate: input.dueDate ? str(input.dueDate, 30) : '',
          status: 'Open',
        })
        await logCreated('issues', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_issue': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Issue.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Issue not found in this project' }
        const fields = { updatedAt: new Date().toISOString() }
        if (input.title) fields.title = str(input.title, 200)
        if (input.description !== undefined) fields.description = str(input.description, 5000)
        if (input.status) fields.status = input.status
        if (input.severity) fields.severity = input.severity
        if (input.assignedTo !== undefined) fields.assignedTo = str(input.assignedTo, 100)
        if (input.resolution !== undefined) fields.resolution = str(input.resolution, 5000)
        const updated = await Issue.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('issues', existing, updated, by, BY_AGENT)
        return { success: true, record: updated }
      }
      case 'delete_issue': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Issue.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Issue not found in this project' }
        await Issue.findByIdAndDelete(input.id)
        await logDeleted('issues', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.title, id: input.id }
      }

      // ── SPACES ───────────────────────────────────────────────────────
      case 'list_spaces': {
        const q = { project: projectId }
        if (input.search) {
          const re = { $regex: str(input.search, 100), $options: 'i' }
          q.$or = [{ title: re }, { tag: re }]
        }
        if (input.parentSpace && input.parentSpace !== 'root') {
          if (isObjectId(input.parentSpace)) q.parentSpace = input.parentSpace
        } else if (input.parentSpace === 'root') {
          q.parentSpace = { $in: [null, undefined, ''] }
        }
        const items = await Space.find(q).select('_id tag title type parentSpace').limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'create_space': {
        if (!input.name) return { success: false, error: 'name is required' }
        const item = await Space.create({
          project: projectId,
          title: str(input.name, 200),
          tag: input.tag ? str(input.tag, 80) : undefined,
          type: input.type ? str(input.type, 100) : undefined,
          parentSpace: (input.parentSpace && isObjectId(input.parentSpace)) ? input.parentSpace : null,
        })
        await logCreated('spaces', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_space': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Space.findOne({ _id: input.id, project: projectId }).lean()
        if (!existing) return { success: false, error: 'Space not found in this project' }
        const fields = {}
        if (input.name) fields.title = str(input.name, 200)
        if (input.tag !== undefined) fields.tag = str(input.tag, 80)
        if (input.type !== undefined) fields.type = str(input.type, 100)
        const updated = await Space.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('spaces', existing, updated, by, BY_AGENT)
        return { success: true, record: updated }
      }
      case 'delete_space': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Space.findOne({ _id: input.id, project: projectId }).lean()
        if (!existing) return { success: false, error: 'Space not found in this project' }
        await Space.findByIdAndDelete(input.id)
        await logDeleted('spaces', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.title, id: input.id }
      }

      // ── TEMPLATES ────────────────────────────────────────────────────
      case 'list_templates': {
        const q = { projectId }
        if (input.type) q.type = { $regex: str(input.type, 100), $options: 'i' }
        if (input.system) q.system = { $regex: str(input.system, 100), $options: 'i' }
        if (input.search) {
          const re = { $regex: str(input.search, 100), $options: 'i' }
          q.$or = [{ tag: re }, { title: re }]
        }
        const items = await Template.find(q).select('_id tag title type system').limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'list_template_presets': {
        return { success: true, presets: listPresets() }
      }
      case 'create_template_from_preset': {
        const preset = getPreset(input.presetKey)
        if (!preset) {
          return { success: false, error: 'Unknown presetKey. Call list_template_presets for the valid keys.' }
        }
        const doc = buildTemplateDoc(projectId, input.presetKey, {
          tag: input.tag ? str(input.tag, 80) : undefined,
          title: input.title ? str(input.title, 160) : undefined,
          system: input.system ? str(input.system, 120) : undefined,
        })
        const item = await Template.create(doc)
        await logCreated('templates', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'get_template': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const item = await Template.findOne({ _id: input.id, projectId }).lean()
        if (!item) return { success: false, error: 'Template not found in this project' }
        return {
          success: true,
          record: pickFields(item, ['_id', 'tag', 'title', 'type', 'system', 'description']),
          content: content.contentCounts(item),
          outline: content.contentOutline(item),
        }
      }
      case 'create_template': {
        if (!input.tag) return { success: false, error: 'tag is required' }
        if (!input.title) return { success: false, error: 'title is required' }
        if (!input.type) return { success: false, error: 'type is required' }
        const item = await Template.create({
          projectId,
          tag: str(input.tag, 80),
          title: str(input.title, 160),
          type: str(input.type, 120),
          system: str(input.system, 120),
          description: str(input.description, 2000),
          attributes: content.setAttributes([], input.attributes),
          components: content.upsertComponents([], input.components).components,
          // Older callers may still send whole arrays; accept them, but the
          // tool schema steers the model to the per-section content tools.
          checklists: Array.isArray(input.checklists) ? input.checklists : [],
          functionalTests: normalizeFunctionalTests(input.functionalTests),
        })
        await logCreated('templates', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_template': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Template.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Template not found in this project' }
        const fields = {}
        if (input.tag) fields.tag = str(input.tag, 80)
        if (input.title) fields.title = str(input.title, 160)
        if (input.type) fields.type = str(input.type, 120)
        if (input.system !== undefined) fields.system = str(input.system, 120)
        if (input.description !== undefined) fields.description = str(input.description, 2000)
        const updated = await Template.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('templates', existing, updated, by, BY_AGENT)
        return { success: true, record: updated }
      }
      case 'delete_template': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await Template.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'Template not found in this project' }
        await Template.findByIdAndDelete(input.id)
        await logDeleted('templates', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.title || existing.tag, id: input.id }
      }

      // ── SYSTEMS ──────────────────────────────────────────────────────
      case 'list_systems': {
        const q = { projectId }
        if (input.type) q.type = { $regex: str(input.type, 100), $options: 'i' }
        if (input.search) {
          const re = { $regex: str(input.search, 100), $options: 'i' }
          q.$or = [{ name: re }, { tag: re }]
        }
        const items = await System.find(q).select('_id tag name type').limit(limit).lean()
        return { success: true, count: items.length, records: items }
      }
      case 'create_system': {
        if (!input.name) return { success: false, error: 'name is required' }
        const item = await System.create({
          projectId,
          name: str(input.name, 160),
          tag: input.tag ? str(input.tag, 80) : undefined,
          type: input.type ? str(input.type, 120) : undefined,
          description: str(input.description, 2000),
        })
        await logCreated('systems', item, by, BY_AGENT)
        return { success: true, record: item.toObject() }
      }
      case 'update_system': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await System.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'System not found in this project' }
        const fields = {}
        if (input.name) fields.name = str(input.name, 160)
        if (input.tag !== undefined) fields.tag = str(input.tag, 80)
        if (input.type !== undefined) fields.type = str(input.type, 120)
        if (input.description !== undefined) fields.description = str(input.description, 2000)
        const updated = await System.findByIdAndUpdate(input.id, { $set: fields }, { new: true }).lean()
        await logUpdated('systems', existing, updated, by, BY_AGENT)
        return { success: true, record: await seenBy(context.access, 'systems', updated) }
      }
      case 'delete_system': {
        if (!input.id || !isObjectId(input.id)) return { success: false, error: 'Valid id is required' }
        const existing = await System.findOne({ _id: input.id, projectId }).lean()
        if (!existing) return { success: false, error: 'System not found in this project' }
        await System.findByIdAndDelete(input.id)
        await logDeleted('systems', existing, by, BY_AGENT)
        return { success: true, deleted: true, name: existing.name, id: input.id }
      }

      // ── COMMISSIONING CONTENT (templates + equipment) ───────────────
      case 'add_checklist_section':
        return editContent(input, context, (doc) => {
          const r = content.addChecklistSection(doc.checklists, input)
          return { set: { checklists: r.checklists }, change: { addedSection: r.section } }
        })
      case 'update_checklist_section':
        return editContent(input, context, (doc) => {
          const r = content.updateChecklistSection(doc.checklists, input)
          return { set: { checklists: r.checklists }, change: { updatedSection: r.section } }
        })
      case 'remove_checklist_section':
        return editContent(input, context, (doc) => {
          const r = content.removeChecklistSection(doc.checklists, input.section_number)
          return { set: { checklists: r.checklists }, change: { removedSection: r.removed } }
        })
      case 'add_functional_test':
        return editContent(input, context, (doc) => {
          const r = content.addFunctionalTest(doc.functionalTests, input, normalizeFunctionalTest)
          return { set: { functionalTests: r.functionalTests }, change: { addedTest: r.test } }
        })
      case 'update_functional_test':
        return editContent(input, context, (doc) => {
          const r = content.updateFunctionalTest(doc.functionalTests, input, normalizeFunctionalTest)
          return { set: { functionalTests: r.functionalTests }, change: { updatedTest: r.test } }
        })
      case 'remove_functional_test':
        return editContent(input, context, (doc) => {
          const r = content.removeFunctionalTest(doc.functionalTests, input.test_number)
          return { set: { functionalTests: r.functionalTests }, change: { removedTest: r.removed } }
        })
      case 'upsert_components':
        return editContent(input, context, (doc) => {
          const r = content.upsertComponents(doc.components, input.components)
          return { set: { components: r.components }, change: { componentsAdded: r.added, componentsUpdated: r.updated } }
        })
      case 'remove_components':
        return editContent(input, context, (doc) => {
          const r = content.removeComponents(doc.components, input.tags)
          return { set: { components: r.components }, change: { componentsRemoved: r.removed } }
        })
      case 'set_attributes':
        return editContent(input, context, (doc) => {
          if (!Array.isArray(input.attributes) && !Array.isArray(input.remove_keys)) {
            throw new content.ContentError('Give attributes to set and/or remove_keys to delete.')
          }
          const attrs = content.setAttributes(doc.attributes, input.attributes, input.remove_keys)
          return { set: { attributes: attrs }, change: { attributes: attrs.length } }
        })
      case 'get_checklist_section':
        return readContent(input, projectId, (doc) => ({ section: content.sectionDetail(doc, input.section_number) }))
      case 'get_functional_test':
        return readContent(input, projectId, (doc) => ({ test: content.testDetail(doc, input.test_number) }))

      default:
        return { success: false, error: `Unknown tool: ${toolName}` }
    }
  } catch (err) {
    console.error(`[agentTools] ${toolName} error`, err && (err.stack || err.message))
    return { success: false, error: err && err.message ? err.message : 'Tool execution failed' }
  }
}

module.exports = {
  getClaudeTools,
  executeTool,
  countKind,
  countRecords,
  getRecordName,
  getToolLabel,
  compactForModel,
  CONTENT_TOOLS,
  TOOLS,
}
