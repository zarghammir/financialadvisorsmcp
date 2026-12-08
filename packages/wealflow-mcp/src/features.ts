export type FeatureStatus = 'ready' | 'planned';

export type Feature = {
  id: string;
  title: string;
  description: string;
  status: FeatureStatus;
};

export const FEATURES: readonly Feature[] = [
  { id: 'find_client', title: 'Find a client by name', description: 'Search people by name.', status: 'ready' },
  { id: 'document_status', title: 'Document status', description: 'Count documents by status for a client.', status: 'ready' },
  { id: 'what_needs_me', title: 'What needs me', description: 'Totals of documents ready for check and facts waiting.', status: 'ready' },
  { id: 'list_features', title: 'List features and guidelines', description: 'Show what this server does and the rules.', status: 'ready' },
  { id: 'onboarding', title: 'Guided onboarding', description: 'Step the user through setup in the chat.', status: 'ready' },
  { id: 'upload', title: 'Upload documents', description: 'How to send files to WealFlow.', status: 'planned' },
];

export const GUIDELINES: readonly string[] = [
  'The file never passes through the AI model.',
  'A SIN never leaves in a tool result; it is masked as ***-***-***.',
  'Page words, page images, readings and fingerprints are never returned.',
  'No delete, merge, approve, edit or SIN action is available.',
  'No tool creates a client from chat.',
];
