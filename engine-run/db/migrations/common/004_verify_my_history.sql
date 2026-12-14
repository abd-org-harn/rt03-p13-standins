-- COMMON (every environment). "Verify my history" (NG-DEC-066; R08 in Dan's reply):
-- the customer's saved fingerprints are compared with NodeGate's history using the published
-- method (ng-chain-sha256-v1). The output holds fingerprints and the comparison result only:
-- no event names, no fixed parts, no text, no line count.
-- Runs as the caller (SECURITY INVOKER), so the caller's wall applies: own workspace only.
--
-- saved: [{"day":"2026-12-11","fingerprint":"..."}]  -> compared with that day's fingerprint
--        [{"fingerprint":"..."}]                       -> looked up anywhere in the history
SET ROLE ng_owner;

CREATE FUNCTION ng.verify_my_history(saved jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  WITH lines AS (
    SELECT seq, hash, prev_hash, recorded_at,
           ng.line_hash(prev_hash, workspace_id, seq, event, fixed, body_digest) AS recomputed,
           lag(hash) OVER (ORDER BY seq) AS prev_line_hash,
           lag(seq)  OVER (ORDER BY seq) AS prev_seq
      FROM ng.diary_lines
     WHERE workspace_id = ng.current_ws()
  ),
  days AS (
    SELECT DISTINCT ON (d) d AS day, hash AS fingerprint
      FROM (SELECT (recorded_at AT TIME ZONE 'UTC')::date AS d, seq, hash FROM lines) x
     ORDER BY d, seq DESC
  )
  SELECT jsonb_build_object(
    'method', 'ng-chain-sha256-v1',
    'chain_intact', (SELECT coalesce(bool_and(
                        recomputed = hash
                        AND prev_hash = coalesce(prev_line_hash, repeat('0', 64))
                        AND seq = coalesce(prev_seq, 0) + 1), true) FROM lines),
    'head', (SELECT hash FROM lines ORDER BY seq DESC LIMIT 1),
    'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', day, 'fingerprint', fingerprint) ORDER BY day), '[]'::jsonb) FROM days),
    'comparison', (
      SELECT coalesce(jsonb_agg(
        CASE WHEN s ? 'day' THEN
          jsonb_build_object('day', s->>'day', 'saved', s->>'fingerprint', 'current', d.fingerprint,
            'result', CASE WHEN d.fingerprint IS NULL THEN 'unknown_day'
                           WHEN d.fingerprint = s->>'fingerprint' THEN 'match'
                           ELSE 'mismatch' END)
        ELSE
          jsonb_build_object('saved', s->>'fingerprint',
            'result', CASE WHEN EXISTS (SELECT 1 FROM lines l WHERE l.hash = s->>'fingerprint')
                           THEN 'found_in_history' ELSE 'not_in_history' END)
        END), '[]'::jsonb)
        FROM jsonb_array_elements(saved) s
        LEFT JOIN days d ON s ? 'day' AND d.day = (s->>'day')::date)
  )
$$;
