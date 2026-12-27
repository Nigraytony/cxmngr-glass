// The parts each record's own report can include, in default order. Shared by
// the record's page and the custom report.
import type { SectionDef } from '../core/settings'

export { EQUIPMENT_REPORT_SECTIONS } from '../../utils/equipmentReport'

export const ISSUE_REPORT_SECTIONS: SectionDef[] = [
  { key: 'condition', label: 'Condition observed' },
  { key: 'requiredAction', label: 'Required action' },
  { key: 'oprItems', label: 'Related OPR items' },
  { key: 'photos', label: 'Photos' },
  { key: 'response', label: 'Contractor response' },
  { key: 'verification', label: 'CxA verification' },
  { key: 'history', label: 'History' },
  { key: 'comments', label: 'Comments' },
  { key: 'distribution', label: 'Distribution' },
]

export const ACTIVITY_REPORT_SECTIONS: SectionDef[] = [
  { key: 'info', label: 'Info (Word export)' },
  { key: 'description', label: 'Meeting Minutes' },
  { key: 'photos', label: 'Photo Log' },
  { key: 'equipmentList', label: 'Equipment Status' },
  { key: 'actions', label: 'Actions (Word export)' },
  { key: 'issues', label: 'Issues Log' },
  { key: 'equipmentReports', label: 'Equipment Reports (Appendix)', enabled: false },
  { key: 'attachments', label: 'Attachments' },
]

export const TASK_REPORT_SECTIONS: SectionDef[] = [
  { key: 'details', label: 'Details' },
  { key: 'description', label: 'Description' },
  { key: 'notes', label: 'Notes' },
  { key: 'subtasks', label: 'Subtasks' },
  { key: 'costs', label: 'Costs', enabled: false },
]
