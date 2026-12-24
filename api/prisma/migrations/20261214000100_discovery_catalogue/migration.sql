CREATE EXTENSION IF NOT EXISTS pg_trgm;
ALTER TABLE "JobLead" ADD COLUMN "missingSince" timestamptz;

-- Independent of link status so an employer refresh cannot republish a suppressed role.
ALTER TABLE "JobLead" ADD COLUMN "discoveryExcluded" boolean NOT NULL DEFAULT false;
CREATE FUNCTION discovery_classify_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE title text := regexp_replace(lower(NEW.role), '[-_/[:space:]]+', ' ', 'g');
BEGIN
  NEW."discoveryExcluded" := NEW."ownerId" IS NULL AND
    title !~ '\m(software|frontend|backend|full stack|data|devops) (engineer|developer|scientist|analyst)\M'
    AND (title ~ '\m(doctors?|nurses?|cardiologists?|paediatricians?|pediatricians?|dermatologists?|pathologists?|oncologists?|orthodontists?|ophthalmologists?|gynaecologists?|gynecologists?|anesthetists?|medical assistants?|clinical pharmacists?|dental hygienists?|medical laboratory technologists?)\M'
      OR title ~ '\m(hardware|pcb|vlsi|asic|fpga|rtl|physical design|analog layout|electronics repair) ((design|verification|validation|layout|test|development|service) )*(engineers?|technicians?|designers?|interns?|trainees?|architects?)\M'
      OR title ~ '\m(physicians?|surgeons?|pharmacists?|dentists?|physiotherapists?|radiologists?|anaesthetists?|anesthesiologists?|staff nurse|registered nurse|nursing officer|medical officer|medical coder|medical coding|medical representative|resident doctor|clinical research associate|clinical laboratory technician|medical lab(oratory)? technician)\M');
  RETURN NEW;
END $$;
CREATE TRIGGER classify_discovery_role BEFORE INSERT OR UPDATE OF role, "ownerId" ON "JobLead"
FOR EACH ROW EXECUTE FUNCTION discovery_classify_role();
UPDATE "JobLead" SET role = role WHERE "ownerId" IS NULL;

CREATE TABLE "DiscoveryObservation" (
  channel text NOT NULL,
  url text NOT NULL,
  "applyUrl" text,
  "firstSeenAt" timestamptz NOT NULL DEFAULT now(),
  "lastSeenAt" timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  decision text NOT NULL,
  PRIMARY KEY(channel, url)
);
CREATE INDEX "DiscoveryObservation_url" ON "DiscoveryObservation"(url);
CREATE INDEX "DiscoveryObservation_applyUrl" ON "DiscoveryObservation"("applyUrl");

CREATE FUNCTION discovery_text(text, text, text, text, text, text, text, text, text[])
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(concat_ws(' ', $1,$2,$3,$4,$5,$6,$7,$8,array_to_string($9,' ')))
$$;

CREATE INDEX "JobLead_active_discovery_text" ON "JobLead" USING gin
  (discovery_text(role, company, location, eligibility, summary, "rawSourceText",
    "experienceText", compensation, skills) gin_trgm_ops)
  WHERE "ownerId" IS NULL AND "linkStatus" = 'OPEN';

CREATE INDEX "JobLead_active_browse" ON "JobLead"
  ("postedAt" DESC, "scrapedAt" DESC, id ASC)
  WHERE "ownerId" IS NULL AND "linkStatus" = 'OPEN';
