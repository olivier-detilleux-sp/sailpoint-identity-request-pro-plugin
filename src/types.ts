export enum AccessItemType {
  ROLE = "ROLE",
  ENTITLEMENT = "ENTITLEMENT",
  APPLICATION = "ACCESS_PROFILE",
}

export enum MetadataFieldType {
  TEXT = "text",
  NUMBER = "number",
  SELECT = "select",
  DATE = "date",
}

export interface MetadataField {
  id: string;
  label: string;
  type: MetadataFieldType;
  options?: string[];
  required?: boolean;
  placeholder?: string;
  description?: string;
}

export interface AccessModelMetadata {
  key: string;
  name: string;
  type: string;
  value: string;
  valueName: string;
  multiselect?: boolean;
}

export interface DimensionAttribute {
  name: string;
  displayName: string;
  derived: boolean;
}

export interface DimensionRef {
  id: string;
  type: string;
  name: string;
}

export interface DimensionDetail extends DimensionRef {
  attributes: Record<string, string[]>;
}

/** Capability flags published by the UI plugin SDK (`context.user.capabilities`). */
export interface UserCapabilityFlags {
  isOrgAdmin: boolean;
  isHelpdesk: boolean;
  isDashboard: boolean;
  isCertAdmin: boolean;
  isReportAdmin: boolean;
  isSourceAdmin: boolean;
  isSourceSubadmin: boolean;
  isRoleAdmin: boolean;
  isRoleSubadmin: boolean;
  isCloudGovAdmin: boolean;
  isCloudGovUser: boolean;
  isSaasManagementAdmin: boolean;
  isSaasManagementReader: boolean;
}

/** The logged-in ISC user, as given by the plugin handshake. */
export interface CurrentUser {
  id: string;
  name: string;
  displayName: string;
  email?: string;
  emailAddress?: string;
  capabilities: UserCapabilityFlags;
}

/** Normalised access item coming from the requestable-objects / entitlements APIs. */
export interface SailPointAccessItem {
  id: string;
  name: string;
  description: string;
  type: string;
  sourceName: string;
  attributes?: Record<string, any>;
  accessModelMetadata?: AccessModelMetadata[];
  dimensional?: boolean;
  dimensionSchema?: {
    dimensionAttributes: DimensionAttribute[];
  };
  dimensionRefs?: DimensionRef[];
  requestStatus?: string;
  requestCommentsRequired?: boolean;
  /** `privilegeLevel` of the search document: drives the displayed risk. */
  privilegeLevel?: string;
  details?: AccessItemDetails;
  /** Access request configuration of the object (search `accessRequestConfig`). */
  requestConfig?: RequestConfig;
}

/** How an object must be requested (comment, end date, additional form...). */
export interface RequestConfig {
  commentsRequired: boolean;
  requireEndDate: boolean;
  reauthorizationRequired?: boolean;
  /** Custom form attached to the object (`formDefinitionId`). */
  formDefinitionId?: string;
  /** Approver types of the approval schemes, in order. */
  approvals: string[];
  maxDuration?: { value: number; timeUnit: string };
}

/** One rendered element of a custom form definition. */
export interface FormField {
  key: string;
  /** TEXT, TEXTAREA, EMAIL, PHONE, DATE, TOGGLE, SELECT, SECTION, DESCRIPTION. */
  type: string;
  label: string;
  required?: boolean;
  helpText?: string;
  placeholder?: string;
  options?: { label: string; value: string }[];
  multiple?: boolean;
  defaultValue?: unknown;
}

export interface FormDefinitionView {
  id: string;
  name: string;
  description?: string;
  fields: FormField[];
}

/** Extra facts shown on a catalog tile (whatever the search document carries). */
export interface AccessItemDetails {
  owner?: string;
  apps?: string[];
  /** Entitlement attribute (e.g. memberOf) and value. */
  attribute?: string;
  value?: string;
  entitlementCount?: number;
  accessProfileCount?: number;
  /** Content of the object, when the search document carries it. */
  entitlements?: ContentRef[];
  accessProfiles?: ContentRef[];
  requestStatus?: string;
  created?: string;
  modified?: string;
}

/** A member of a role / access profile (entitlement or access profile). */
export interface ContentRef {
  id?: string;
  name: string;
  description?: string;
  source?: string;
  attribute?: string;
  value?: string;
}

export interface Identity {
  id: string;
  name: string;
  displayName: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  emailAddress?: string;
  attributes?: Record<string, any>;
  access?: IdentityAccessItem[];
  /** Accounts of the identity (POST /beta/identities/search). */
  accounts?: IdentityAccount[];
  /** Counters and status given by POST /beta/identities/search. */
  summary?: IdentitySummary;
  /** Access kinds the current user is not allowed to read for this identity. */
  accessRestricted?: Partial<
    Record<"ROLE" | "ACCESS_PROFILE" | "ENTITLEMENT", boolean>
  >;
  /** Why the detailed access could not be read (shown next to the message). */
  accessError?: string;
}

/** Account of an identity on a source. */
export interface IdentityAccount {
  id: string;
  name: string;
  accountId?: string;
  source: { id: string; name: string; type?: string };
  disabled?: boolean;
  locked?: boolean;
  privileged?: boolean;
  manuallyCorrelated?: boolean;
  passwordLastSet?: number | null;
  created?: number;
  /** Entitlement values held on the account, by attribute. */
  entitlementAttributes?: Record<string, string[]>;
}

/** Status and counters of an identity (identities search document). */
export interface IdentitySummary {
  status?: string;
  inactive?: boolean;
  isManager?: boolean;
  manager?: { id: string; name: string };
  identityProfile?: string;
  jobTitle?: string;
  department?: string;
  location?: string;
  accessCount?: number;
  entitlementCount?: number;
  roleCount?: number;
  accessProfileCount?: number;
  accountCount?: number;
  apps?: { id: string; name: string; source?: string }[];
  synced?: string;
}

/** One page of identities plus the total number of matches when the API reports it. */
export interface IdentitySearchResult {
  identities: Identity[];
  total?: number;
}

/** A filter value with the number of identities that carry it. */
export interface IdentityFacetValue {
  value: string;
  count: number;
}

/** Exhaustive filter values per identity attribute key (from the search index). */
export type IdentityFacets = Record<string, IdentityFacetValue[]>;

export interface IdentityAccessItem {
  id: string;
  name: string;
  displayName: string;
  type: "ROLE" | "ENTITLEMENT" | "ACCESS_PROFILE";
  description?: string;
  source?: { id: string; name: string; type?: string }; // For entitlements and access profiles
  privileged?: boolean;
  attribute?: string; // For entitlements
  value?: string; // For entitlements
  standalone?: boolean;
  owner?: { id: string; name: string; displayName: string }; // For roles and access profiles
  disabled?: boolean; // For roles
  revocable?: boolean; // For roles/access profiles
  startDate?: string | null;
  removeDate?: string | null;
}

export interface RoleAssignmentContextAttribute {
  attribute: string;
  value: any;
  derived?: boolean;
}

export interface RoleAssignmentDetail {
  id: string;
  role?: {
    type: string;
    id: string;
    name: string;
  };
  identityId: string;
  assignmentContext?: {
    requested?: {
      contextAttributes?: RoleAssignmentContextAttribute[];
    };
    matched?: Array<{
      roleRef?: { type: string; id: string; name: string };
      matchedAttributes?: RoleAssignmentContextAttribute[];
    }>;
  };
  // Add other relevant fields from the API response if needed
}

export interface AccessRequestConfig {
  requestOnBehalfOfConfig?: {
    allowRequestOnBehalfOfAnyoneByAnyone: boolean;
    allowRequestOnBehalfOfEmployeeByManager: boolean;
  };
}

export interface PublicIdentityConfig {
  /** Attributes usable as filters (configured public attributes). */
  attributes: Array<{
    key: string;
    name: string;
  }>;
  /** Field keys the free-text search covers (public-identities v2 visible attributes). */
  searchFields?: string[];
}

export interface AccessItem {
  id: string;
  name: string;
  description: string;
  type: AccessItemType;
  source: string;
  /** Privilege level of the object (search `privilegeLevel`), undefined when unknown. */
  risk?: string;
  details?: AccessItemDetails;
  dimensional?: boolean;
  metadataFields: MetadataField[];
  rawAttributes?: Record<string, any>;
  accessModelMetadata?: AccessModelMetadata[];
  dimensionSchema?: {
    dimensionAttributes: DimensionAttribute[];
  };
  dimensionRefs?: DimensionRef[];
  requestConfig?: RequestConfig;
}

/** A source app (ISC "application") shown in the Applications catalog mode. */
export interface AppItem {
  id: string;
  name: string;
  description: string;
  sourceId?: string;
  sourceName?: string;
}

/** An access profile linked to a source app (the requestable unit of an application). */
export interface AppAccessProfile {
  id: string;
  name: string;
  description: string;
  sourceName?: string;
  /** Flattened access model metadata, when the tenant exposes it to the user. */
  accessModelMetadata?: AccessModelMetadata[];
}

export interface PendingRequest {
  item: AccessItem;
  values: Record<string, any>;
}

export interface AccessRequestPhase {
  started: string;
  finished: string | null;
  name: string;
  result: string | null;
  state: string;
  phaseReference: string | null;
}

export interface ApprovalDetail {
  scheme: string;
  status: string;
  approverComments: string | null;
  comment: string | null;
  currentOwner: {
    type: string;
    id: string | null;
    name: string | null;
  } | null;
  currentOwners?: Array<{ type: string; id: string | null; name: string | null }> | null;
  originalOwner?: { type: string; id: string | null; name: string | null } | null;
  forwarded?: boolean;
  modified?: string | null;
  reviewedBy?: { type: string; id: string | null; name: string | null } | null;
}

/** Server-side filters of `GET /access-request-status`. */
export interface RequestListFilters {
  /** regarding-identity / requested-for / requested-by (always the caller). */
  scope: "regarding" | "requestedFor" | "requestedBy";
  /** YYYY-MM-DD, applied to `created`. */
  createdFrom?: string;
  createdTo?: string;
}

/** One access of a side of a separation-of-duties conflict. */
export interface SodCriterion {
  id?: string | null;
  name?: string | null;
  type?: string | null;
  /** True when the identity already holds it (STANDING), false when requested (PENDING). */
  existing?: boolean | null;
  conflictType?: string | null;
}

/** An ITSM / ServiceDesk ticket linked to a provisioning account request. */
export interface ItsmTicket {
  ticketId: string;
  status?: string | null;
  targetName?: string | null;
  sourceName?: string | null;
}

/** What a SoD policy says about severity and how to fix / mitigate a violation. */
export interface SodPolicyInfo {
  id: string;
  name: string;
  description?: string | null;
  /** CRITICAL | HIGH | MEDIUM | LOW (HIGH when the policy does not set one). */
  level?: string | null;
  correctionAdvice?: string | null;
  compensatingControls?: string | null;
}

export interface AccessRequestStatus {
  accessRequestId: string;
  name: string;
  type: AccessItemType;
  id: string | null;
  state: string;
  created: string;
  modified: string;
  requester: {
    id: string;
    name: string;
  };
  requestedFor: {
    id: string;
    name: string;
  };
  requestType: string;
  accessRequestPhases: AccessRequestPhase[];
  approvalDetails: ApprovalDetail[];
  approvalIds?: string[];
  accessRequestContext?: {
    contextAttributes: Array<{
      attribute: string;
      value: any;
      derived?: boolean;
    }>;
  };
  manualWorkItemDetails: any[] | null;
  cancelledRequestDetails: {
    comment: string | null;
    owner: {
      name: string | null;
    } | null;
    modified?: string | null;
  } | null;
  errorMessages: any[] | null;
  description?: string | null;
  form?: {
    formDefinitionId?: string | null;
    formInstanceId?: string | null;
    formData?: Record<string, any> | null;
    formElements?: any[] | null;
  } | null;
  requesterComment?: {
    comment: string | null;
    created?: string | null;
    author?: { name: string | null } | null;
  } | null;
  sodViolationContext?: {
    state?: string | null;
    violationCheckResult?: {
      violatedPolicies?: Array<{ id?: string | null; name?: string | null }> | null;
      violationContexts?: Array<{
        policy?: { id?: string | null; name?: string | null } | null;
        conflictingAccessCriteria?: {
          leftCriteria?: { criteriaList?: SodCriterion[] | null } | null;
          rightCriteria?: { criteriaList?: SodCriterion[] | null } | null;
        } | null;
      }> | null;
    } | null;
    preventSetting?: string | null;
  } | null;
  startDate?: string | null;
  removeDate?: string | null;
  cancelable?: boolean;
  /** Free key/value pairs sent with the request (batch id of the plugin). */
  clientMetadata?: Record<string, string> | null;
  requestedAccounts?: Array<{
    name?: string | null;
    accountId?: string | null;
    sourceName?: string | null;
  }> | null;
}

/** A request concerning a team member that is still in progress. */
export interface TeamPendingItem {
  key: string;
  accessRequestId: string;
  name: string;
  type: string;
  requestType?: string;
  requestedFor: { id: string; name: string };
  requester?: string;
  created: string;
  /**
   * approval: waits for the current user's decision (pending approvals API).
   * request: made by the current user, still running (access-request-status).
   */
  kind: "approval" | "request";
  /** Who has to act next (requests made by the current user). */
  waitingFor?: string;
  /** Number of SoD policies the request would violate. */
  sodViolations?: number;
  privileged?: boolean;
  startDate?: string | null;
  removeDate?: string | null;
  /** The request can still be cancelled (requests made by the current user). */
  cancelable?: boolean;
  /** Full status of a request made by the current user (reminders, details). */
  request?: AccessRequestStatus;
}

export interface TeamFollowUp {
  me: string;
  /** Direct reports (the current user excluded). */
  members: Identity[];
  /** False when the team came without its access (expirations / gaps unavailable). */
  hasAccessData: boolean;
}

export interface TeamPendingResult {
  items: TeamPendingItem[];
  approvalsFailed: boolean;
  requestsFailed: boolean;
}

/** A form instance created for an object being requested (and the API route it lives on). */
export interface FormInstanceRef {
  id: string;
  base: string;
}
