// Pseudonymisation before a model call (docs/PSEUDONYMISIERUNG.md), shared by the knowledge search and the agent runtime.
export { PLACEHOLDER_KINDS, type PlaceholderKind } from './placeholders';
export { createPseudonymSession, pseudonymize, PseudonymSession, type Issue, type KnownEntity, type RestoreOptions, type RestoreResult, type SessionOptions } from './session';
export { maskedValue, maskName, maskPhone } from './mask';
export { PATTERN_DETECTORS, validIban } from './detectors';
export { COMMON_FIRST_NAMES, DEFAULT_NAME_DETECTORS, firstNameDetector, salutationNames, type Detector } from './names';
export { createMemoryMappingStore, type MappingStore } from './store';
export { createSafeLogger, type SafeLogger } from './log';
export { assertModelAllowed, findSpecialCategories, SpecialCategoryError, withoutSpecialCategories, SPECIAL_CATEGORIES } from './guard';
