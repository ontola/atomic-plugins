export { loadOpenApiDocument } from './openapi/load.js';
export type { OpenApiSource } from './openapi/load.js';
export { resolveRefs } from './openapi/resolve-refs.js';
export { applyOverlay, loadOverlay } from './openapi/overlay.js';
export type { OverlayAction, OverlayDocument } from './openapi/overlay.js';
export type {
  OpenApiDocument,
  OperationObject,
  ParameterObject,
  SchemaObject,
} from './openapi/types.js';

export { discoverResources } from './resources/discover.js';
export type { ResourceRoute } from './resources/discover.js';

export { generateFromSchema } from './fake-data/generate.js';

export { createMockServer } from './mock-server/server.js';
export type { MockServer } from './mock-server/server.js';

export { createApiClient } from './client/node.js';
export { defaultWriteFailureClass } from './client/client.js';
export type { ApiClientOptions } from './client/node.js';
export { credentialsFromEnv } from './client/credentials.js';
export type {
  ApiClient,
  PaginateOptions,
  PollingHandle,
  PollOptions,
  SyncResult,
  CollectionCoverage,
  IncompleteRead,
  MatchedCreate,
  PendingWriteInfo,
  PendingWriteState,
  PendingWriteType,
  WritePreconditionState,
  WriteConflict,
  WriteResolution,
  WriteFailure,
  WriteFailureClass,
  AuthBlock,
  MissingRecord,
  MissingRecordEvidence,
  PresenceChange,
  PresenceMark,
  PresenceMarkValue,
  MissingRecordFailure,
} from './client/client.js';
export { InMemoryStorageAdapter } from './client/storage.js';
export type { StorageAdapter } from './client/storage.js';
export { mergePatch } from './client/merge-patch.js';
export { fingerprint } from './client/fingerprint.js';
export { replaceOf, replaceBlock } from './client/replace.js';
export type { BlockObject, ReplaceDeclaration } from './client/replace.js';
export {
  unkeyedListsOf,
  flattenList,
  nestList,
  pairItems,
  mergeUnkeyedList,
} from './client/unkeyed-lists.js';
export type {
  UnkeyedList,
  FlatListItem,
  LocalListItem,
  MergedListItem,
  UnkeyedListMerge,
} from './client/unkeyed-lists.js';

// The read path (also available without Node built-ins as `syncables/browser`).
export {
  prepareDocument,
  describePlatform,
  readPlatform,
  paginate as paginateOperation,
} from './read/read.js';
export type {
  PaginateOptions as PaginateOperationOptions,
  ReadOptions,
  ReadRecord,
  ReadResult,
} from './read/read.js';
export { mergeQuerySelections } from './read/model.js';
export type { PlatformDescription, QuerySelection } from './read/model.js';
export {
  DATATYPES,
  deriveOntology,
  ontologyShortname,
} from './read/ontology.js';
export type { Datatype, Ontology, Term } from './read/ontology.js';
export { coveredSpan, instantsOf, wallClockParam } from './read/time-zone.js';
export type { CoveredSpan, FieldSpan, ReadCoverage } from './read/time-zone.js';
export { DEFAULT_READ_LIMITS } from './read/pages.js';
export type { ReadLimits } from './read/pages.js';
export { fetchTransport } from './read/transport.js';
export type {
  FetchLike,
  ListMethod,
  Transport,
  PurposedRequest,
  RequestPurpose,
  TransportRequest,
  TransportResponse,
  HttpMethod,
} from './read/transport.js';
export {
  apiKeyAuth,
  bearerAuth,
  authenticatedTransport,
} from './client/auth.js';
export type { Authenticate, Credentials } from './client/auth.js';
export { readCollections } from './read/collections.js';
export type {
  CollectionReadOptions,
  CollectionReadResult,
  CollectionSnapshot,
} from './read/collections.js';
export type { RawReadResponse, StoreReadResponse } from './read/responses.js';
export {
  deriveRuntimeClass,
  readRuntimeMembers,
  runtimeSchemasOf,
} from './read/runtime-schemas.js';
export type {
  RuntimeClass,
  RuntimeDescriber,
  RuntimeMembers,
  RuntimeProperty,
  RuntimeSchema,
} from './read/runtime-schemas.js';
export {
  absoluteIri,
  checkProduces,
  lensFits,
  parseProduces,
  producedClasses,
  resourcesProducing,
  sameSubject,
} from './read/produced-classes.js';
export type {
  ProducedClass,
  ResourceProduction,
} from './read/produced-classes.js';
export { buildBody, buildQuery } from './pagination/request-builder.js';
export type { PageCursor } from './pagination/request-builder.js';
export { parseLinkHeader } from './pagination/response-parser.js';
export { LinkRefused, resolveLink } from './pagination/links.js';
export type { ResolveLinkOptions } from './pagination/links.js';
export type { LinkResolutionObject } from './pagination/types.js';
export {
  classifyThrottling,
  declaredThrottling,
  fallbackWindow,
  headerTime,
  limitsInForce,
  operationBuckets,
  parseTiers,
} from './throttling/throttling.js';
export type {
  BodyPredicate,
  HeaderPredicate,
  HeaderRole,
  HeaderRoleObject,
  SignalObject,
  ThrottlingDeclaration,
  Tier,
  ThrottlingMeaning,
  ThrottlingResponse,
  ThrottlingVerdict,
  TimeUnit,
} from './throttling/throttling.js';
export { resolveReference } from './read/references.js';
export type { ResolvedReference } from './read/references.js';
export { Pacer } from './throttling/pacing.js';
export type { Quota } from './throttling/pacing.js';
export { halves, WindowReadError } from './pagination/window.js';
export type {
  RangeWindowObject,
  WindowBounds,
  WindowFormat,
  WindowUnit,
} from './pagination/types.js';
export { PageReadError, responseIncomplete } from './read/pages.js';
export type { WalkOutcome, WindowRange } from './read/pages.js';
export type {
  IncompleteObject,
  JsonScalar,
  ShortPageObject,
} from './pagination/types.js';

export {
  PaginationSchemeError,
  invalidAutoDetected,
  resolveEffectiveScheme,
} from './pagination/autodetect.js';
export type { EffectiveScheme } from './pagination/autodetect.js';
export { validatePaginationScheme } from './pagination/validate.js';
export type {
  AutoDetectObject,
  PaginationApplicationObject,
  PaginationResponseState,
  PaginationSchemeObject,
  PaginationSchemesMap,
  RequestRole,
  ResponseRole,
  SchemeType,
} from './pagination/types.js';

// The daemon side of a webhook inbox (ontola/atomic-plugins#369): signed
// requests to the receiver, its consumer routes, and the journal-before-ack
// consumer. Signing is Node only; the rest is also in `syncables/browser`,
// which needs no `URL`, `Buffer` or `TextDecoder` for it (a QuickJS sandbox).
export {
  agentKeyFromSeed,
  sha256Hex,
  signedTransport,
  v2Headers,
  v2Message,
} from './inbox/sign.js';
export type { AtomicAgentKey } from './inbox/sign.js';
export {
  DEFAULT_BACKOFF_SECONDS,
  InboxClient,
  InboxError,
  parseRetryAfter,
} from './inbox/client.js';
export type {
  GapMarker,
  InboxEvent,
  InboxEventPage,
  InboxSubscription,
  ReconciliationRequired,
  SubscribeRequest,
} from './inbox/client.js';
export {
  DEFAULT_WAIT_SECONDS,
  InboxConsumer,
  InMemoryInboxJournal,
} from './inbox/consumer.js';
export type {
  InboxConsumerOptions,
  InboxJournal,
  StepResult,
  StoredSubscription,
} from './inbox/consumer.js';
export { decodeBase64Utf8, pathSegment, scopedReads } from './inbox/reads.js';
export type { ScopedRead } from './inbox/reads.js';

export {
  validatePrincipalRead,
  describeAuthenticatedPrincipals,
  resolveAuthenticatedPrincipal,
} from './read/principal.js';
export type {
  PrincipalIdentifier,
  AuthenticatedPrincipalDescription,
  AuthenticatedPrincipal,
  ResolveAuthenticatedPrincipalOptions,
} from './read/principal.js';
export {
  describeCollections,
  bindCollection,
  bindCollectionNavigation,
  relatedCollectionReads,
  resolveCollectionNavigation,
  readBoundCollection,
  validateCollectionRead,
  validateDescriberRead,
  validateCollectionNavigationRead,
  validateCollectionEntryRead,
} from './read/navigation.js';
export type {
  CollectionEntrypoint,
  BindCollectionNavigationOptions,
  ValidateCollectionEntryReadOptions,
  CollectionColumn,
  CollectionRelationship,
  CollectionDescription,
  CollectionInput,
  BoundCollection,
  CollectionNavigation,
  BindCollectionOptions,
  RelatedCollectionOptions,
  BoundCollectionReadOptions,
} from './read/navigation.js';
export { projectReadRecord } from './read/read.js';
export type { ProjectReadRecordOptions } from './read/read.js';
export type { ReadCollection } from './read/model.js';

export {
  describeEntityTypes,
  resolveEntityIdentity,
  parseReadSelection,
  readSelectionKey,
  compileReadSelection,
  projectEntityObservation,
  readSelection,
} from './read/flat-selection.js';
export type {
  IdentityValue,
  TypedReadContext,
  EntityIdentity,
  EntityTypeDescription,
  OriginRecord,
  RelationshipSelector,
  ReadSelection,
  FieldEvidence,
  ReadProvenance,
  EntityObservation,
  SelectionPartition,
  SelectionReadResult,
  CompileReadSelectionOptions,
  CompiledReadSelection,
  ReadSelectionOptions,
} from './read/flat-selection.js';

export {
  embeddedResourcesOf,
  resolveEmbeddedResource,
} from './read/embedded-resources.js';
export type {
  EmbeddedResourceDeclaration,
  EmbeddedResourceResolution,
  ResolvedEmbeddedObject,
} from './read/embedded-resources.js';
export {
  describeResourceFields,
  resolveResourceField,
} from './read/resource-fields.js';
export type {
  ResourceFieldDescription,
  ResourceFieldResolution,
  ResolvedResourceFieldObject,
} from './read/resource-fields.js';
