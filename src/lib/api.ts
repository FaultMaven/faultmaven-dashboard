// Simplified API client for faultmaven-dashboard
// This file re-exports from modular structure for backward compatibility

// Re-export everything from auth module
export {
  AuthManager,
  authManager,
  devLogin,
  ssoExchange,
  logoutAuth,
  getAccountProfile,
  SIGNOUT_NOTICE_KEY,
  AuthenticationError,
} from './auth';
export type { AuthState, LogoutOutcome, AccountProfile, AccountOrganization } from './auth';

export { getUserPreferences, saveUserPreferences } from './preferences';
export type { UserPreferences } from './preferences';

// Re-export everything from knowledge module
export {
  uploadDocument,
  listDocuments,
  deleteDocument,
  uploadAdminDocument,
  listAdminDocuments,
  deleteAdminDocument,
} from './knowledge';

export type {
  KBDocument,
  AdminKBDocument,
  KBDocumentListItem,
  AdminKBDocumentListItem,
  KBDocumentUploadResult,
  KBDocumentUpdateResult,
  ScopeCounts,
  DocumentListResponse,
  AdminDocumentListResponse,
  UploadDocumentParams,
  UploadAdminDocumentParams,
} from './knowledge';

// Re-export conversion module
export {
  convertDocument,
  listConversions,
  getConversion,
  updateDraft,
  verifyDraft,
  deleteDraft,
} from './knowledge';

export type {
  ConversionResponse,
  ConversionDraft,
  ConversionJobSummary,
  VerifyResponse,
  QualityScore,
  ValidationResult,
} from './knowledge';

// Re-export cases module
export {
  listCases,
  getAdminCases,
  getCaseDetail,
  getCaseRecord,
  deleteCase,
  searchCases,
  shareCaseWithTeam,
  unshareCaseFromTeam,
  getDriverCandidates,
  reassignCaseDriver,
  setCaseRunbookUse,
  getCaseMessages,
  getUploadedFiles,
  getUploadedFileDetails,
  getCaseEvidenceList,
  getEvidenceDetails,
  getCaseUI,
  getCaseReports,
  getCaseReportDownloadUrl,
  buildCaseMarkdown,
  fetchCaseMarkdown,
} from './cases';

export type { CaseSearchOptions } from './cases';

export type {
  CaseSummary,
  CaseSource,
  CaseDetail,
  CaseListResponse,
  AdminCaseMetadata,
  AdminCaseListResult,
  CaseFilters,
  CaseDriverCandidate,
  Team,
  CaseMessagesResponse,
  UploadedFile,
  UploadedFilesResponse,
  UploadedFileDetails,
  DerivedEvidence,
  HypothesisState,
  HypothesisSummary,
  CaseUIStatus,
  CaseUIResponse,
  SourceFileReference,
  RelatedHypothesis,
  EvidenceDetails,
  CaseEvidenceListResponse,
  CaseReport,
  CaseMessage,
  InvestigationStage,
} from './cases';

// Re-export teams module (read-only team listing, ADR-013 §D4)
export { listTeams } from './teams';

// Re-export LLM configuration module
export {
  getLLMConfig,
  updateLLMConfig,
  testProviderConnection,
  getEnvConfigStatus,
} from './llm';

export type {
  LLMProvider,
  LLMConfig,
  LLMConfigUpdate,
  LLMConfigUpdateResult,
  LLMRole,
  LLMRoleRouting,
  ProviderConnectionTestResult,
  EnvConfigStatus,
  ProviderName,
} from './llm';

// Re-export user management module
export {
  listUsers,
  updateUserRole,
  deactivateUser,
  revokeUserTokens,
  unfinishedSignOut,
} from './users';

export type {
  UnfinishedSignOut,
  UserProfile,
  UserListResponse,
  UserRoleUpdate,
  DashboardRoleValue,
} from './users';

// Re-export config for convenience
import config from '../config';
export { config };
