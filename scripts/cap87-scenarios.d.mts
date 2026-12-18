export interface Cap87ScenarioCounts {
  total: number;
  ml_dsa_44: number;
  ml_dsa_65: number;
  ml_dsa_87: number;
}
export function parseCap87Listing(listing: string): Cap87ScenarioCounts;
export function parseDocumentedCap87Counts(markdown: string): Cap87ScenarioCounts;
export function verifyCap87Counts(actual: Cap87ScenarioCounts, documented: Cap87ScenarioCounts): Cap87ScenarioCounts;
