// Another `Owner` (same name, different type): becomes `Owner_2` in `$defs`.
export interface Owner {
  legacyId: number
}
export type LegacyOwner = Owner
