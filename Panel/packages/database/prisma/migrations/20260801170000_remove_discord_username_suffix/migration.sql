DO $$
BEGIN
  IF EXISTS (
    WITH proposed AS (
      SELECT
        candidate.id,
        regexp_replace(candidate.username, '-[0-9]{6}$', '') AS username
      FROM "user" AS candidate
      JOIN account AS candidate_account
        ON candidate_account."userId" = candidate.id
        AND candidate_account."providerId" = 'discord'
      WHERE candidate.username ~ '-[0-9]{6}$'
    )
    SELECT 1
    FROM proposed
    GROUP BY lower(proposed.username)
    HAVING count(*) > 1
  ) OR EXISTS (
    WITH proposed AS (
      SELECT
        candidate.id,
        regexp_replace(candidate.username, '-[0-9]{6}$', '') AS username
      FROM "user" AS candidate
      JOIN account AS candidate_account
        ON candidate_account."userId" = candidate.id
        AND candidate_account."providerId" = 'discord'
      WHERE candidate.username ~ '-[0-9]{6}$'
    )
    SELECT 1
    FROM proposed
    JOIN "user" AS existing
      ON lower(existing.username) = lower(proposed.username)
      AND existing.id <> proposed.id
  ) THEN
    RAISE EXCEPTION 'cannot remove Discord username suffix because a username is already in use';
  END IF;

  UPDATE "user" AS candidate
  SET
    username = regexp_replace(candidate.username, '-[0-9]{6}$', ''),
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE candidate.username ~ '-[0-9]{6}$'
    AND EXISTS (
      SELECT 1
      FROM account
      WHERE account."userId" = candidate.id
        AND account."providerId" = 'discord'
    );
END $$;
