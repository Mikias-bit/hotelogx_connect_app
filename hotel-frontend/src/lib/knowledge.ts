export const knowledgeGroups = {
  'Property knowledge': ['Hotel Information', 'Hotel Policies', 'Room amenities and equipment', 'Hotel facilities and service directory'],
  'Guest services': ['Upsells', 'Housekeeping service catalogue', 'Food and beverage', 'Transportation and accessibility', 'Local Recommendations'],
  'Operational intelligence': ['Standard operating procedures', 'Maintenance and troubleshooting', 'Complaint and escalation rules', 'Safety and emergency procedures', 'Lost and found procedures'],
  'Dynamic knowledge': ['Temporary announcements', 'Service disruptions', 'Seasonal information', 'Approved frequently asked questions'],
} as const;
export const knowledgeCategories = Object.values(knowledgeGroups).flat();
export type KnowledgeCategory = typeof knowledgeCategories[number];
export interface ServiceConfig {
  service_id: string; available: boolean; complimentary: boolean; price: number; currency: string;
  department: 'Housekeeping' | 'Front Office'; requires_task: boolean; required_fields: string[];
  default_quantity: number; requires_date: boolean; requires_time: boolean; requires_confirmation: boolean;
}
export interface KnowledgeEntry {
  id?: string; version?: number; kind: 'service' | 'rule' | 'article' | 'announcement' | 'faq';
  category: KnowledgeCategory; title: string; content: string; aliases: string[];
  config: Partial<ServiceConfig> & { intent?: string; action?: string; question?: string };
  status: 'draft' | 'approved' | 'archived'; audience: 'guest' | 'staff'; validFrom: string | null; validUntil: string | null;
  approvedBy?: string; approvedAt?: string;
}
export interface KnowledgeGap { id: string; question: string; category: KnowledgeCategory; occurrences: number }
export interface KnowledgeManagementData { entries: KnowledgeEntry[]; gaps: KnowledgeGap[] }
export function newKnowledgeEntry(): KnowledgeEntry {
  return { kind: 'article', category: 'Hotel Information', title: '', content: '', aliases: [], config: {}, status: 'draft', audience: 'guest', validFrom: null, validUntil: null };
}
