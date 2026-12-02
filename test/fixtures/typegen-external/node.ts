/** Outside the app root: never becomes `$defs`, it is expanded (and recursion is cut). */
export interface ExternalNode {
  label: string
  next?: ExternalNode
}
