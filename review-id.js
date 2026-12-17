// Parse a reviewer link locally; never fetch arbitrary user-supplied URLs.
export function reviewId(ref) {
  if (typeof ref !== 'string') return null;
  let candidate=ref.trim();
  if (/^https?:\/\//i.test(candidate)) {
    try { candidate=new URL(candidate).pathname } catch { return null }
  }
  return /^(?:\/r\/)?([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/.exec(candidate)?.[1] || null;
}
export const reviewerTools=['review_read','review_wait','review_comment','review_participate'];
