// Item categories (item.category) and their display names
export const CATEGORIES = ['project', 'server', 'tool', 'zigbee-gateway', 'workplace']
export const CATEGORY_LABELS = { project: 'Project', server: 'Server', tool: 'Tool', 'zigbee-gateway': 'Tool: Zigbee', workplace: 'Workplace' }

// Category filter of the dashboard: zigbee gateways are listed under "Tool"
const FILTER_GROUP = { 'zigbee-gateway': 'tool' }
export const FILTER_CATEGORIES = CATEGORIES.filter(c => !FILTER_GROUP[c])
export const filterCategoryOf = (category) => FILTER_GROUP[category] ?? category
