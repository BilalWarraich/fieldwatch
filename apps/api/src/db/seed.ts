/**
 * Demo data: two organisations, so you can see tenant isolation for yourself.
 * Every demo account uses the password "fieldwatch-demo".
 *
 * Runs as the database owner and wipes existing data. Refuses to run in production.
 */
import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { Client } from 'pg';
import type { Category, Role, Severity, Status } from '@fieldwatch/shared';

export const DEMO_PASSWORD = 'fieldwatch-demo';

interface SeedUser {
  email: string;
  name: string;
}

const USERS: SeedUser[] = [
  { email: 'sara@harborpoint.test', name: 'Sara Haddad' },
  { email: 'omar@harborpoint.test', name: 'Omar Farouk' },
  { email: 'lina@harborpoint.test', name: 'Lina Qureshi' },
  { email: 'yusuf@harborpoint.test', name: 'Yusuf Rahman' },
  { email: 'client@harborpoint.test', name: 'Priya Nair' },
  { email: 'dan@ridgeline.test', name: 'Dan Okafor' },
  { email: 'mei@ridgeline.test', name: 'Mei Tanaka' },
];

const ORGS: { name: string; slug: string; members: [string, Role][]; sites: [string, string][] }[] = [
  {
    name: 'Harbor Point Construction',
    slug: 'harbor-point',
    members: [
      ['sara@harborpoint.test', 'owner'],
      ['omar@harborpoint.test', 'admin'],
      ['lina@harborpoint.test', 'inspector'],
      ['yusuf@harborpoint.test', 'inspector'],
      ['client@harborpoint.test', 'viewer'],
    ],
    sites: [
      ['North Tower', 'NT'],
      ['Pier 4 Warehouse', 'P4'],
      ['Batch Plant', 'BP'],
      ['Site Office', 'SO'],
    ],
  },
  {
    name: 'Ridgeline Logistics',
    slug: 'ridgeline',
    members: [
      ['dan@ridgeline.test', 'owner'],
      ['mei@ridgeline.test', 'inspector'],
      // Sara belongs to both organisations: use the org switcher to see the second one.
      ['sara@harborpoint.test', 'admin'],
    ],
    sites: [
      ['Cross-dock Hub', 'XD1'],
      ['Cold Store', 'CS'],
    ],
  },
];

const TEMPLATES: [string, string, Category, Severity][] = [
  ['Missing guard rail on level 6 slab edge', 'Edge protection removed for formwork and not reinstated.', 'unsafe_condition', 'critical'],
  ['Worker on ladder without three points of contact', 'Carrying conduit while climbing.', 'unsafe_act', 'medium'],
  ['Forklift reversing without spotter', 'Blind corner by racking aisle C.', 'unsafe_act', 'high'],
  ['Spill kit empty at refuelling point', 'Absorbent pads used and not restocked.', 'unsafe_condition', 'medium'],
  ['Near miss: dropped spanner from scaffold', 'No toe boards on the east lift. Area below not barricaded.', 'near_miss', 'high'],
  ['Expired fire extinguisher in site office', 'Inspection tag last signed 14 months ago.', 'unsafe_condition', 'low'],
  ['Excellent housekeeping in rebar yard', 'Bundles tagged, walkways clear. Shared with all crews.', 'positive', 'low'],
  ['Hot work without permit displayed', 'Grinding near the cable tray; permit not at the work face.', 'unsafe_act', 'high'],
  ['Damaged extension lead in use', 'Outer sheath cut; taped over.', 'unsafe_condition', 'medium'],
  ['Crane lift plan not signed by lift supervisor', 'Tandem lift scheduled for tomorrow.', 'unsafe_condition', 'critical'],
  ['Pedestrian walkway blocked by pallets', 'Staff walking through the vehicle lane.', 'unsafe_condition', 'medium'],
  ['Near miss: reversing truck and cyclist at gate', 'Banksman was on break; no cover arranged.', 'near_miss', 'critical'],
  ['Hearing protection not worn at batching', 'Noise above 85 dB near the mixer.', 'unsafe_act', 'low'],
  ['Good toolbox talk on heat stress', 'Crew leader covered hydration breaks and the buddy system.', 'positive', 'low'],
  ['Unsecured gas cylinders', 'Two acetylene cylinders standing without chains.', 'unsafe_condition', 'high'],
  ['Excavation edge without barrier', 'Trench 1.8 m deep beside the haul road.', 'unsafe_condition', 'critical'],
];

/** Small deterministic PRNG so the demo looks the same on every machine. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export async function seed(adminUrl: string, log = console.log): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database');
  const db = new Client({ connectionString: adminUrl });
  await db.connect();
  const rand = rng(42);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  try {
    await db.query('begin');
    await db.query('truncate audit_log, comments, observations, sites, invites, memberships, orgs, refresh_tokens, password_reset_tokens, outbox_emails, users cascade');

    const hash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });
    const userIds = new Map<string, string>();
    for (const u of USERS) {
      const id = randomUUID();
      userIds.set(u.email, id);
      await db.query('insert into users (id, email, name, password_hash) values ($1, $2, $3, $4)', [id, u.email, u.name, hash]);
    }

    for (const [orgIndex, org] of ORGS.entries()) {
      const orgId = randomUUID();
      await db.query('insert into orgs (id, name, slug, created_at) values ($1, $2, $3, now() - interval \'60 days\')', [orgId, org.name, org.slug]);
      for (const [email, role] of org.members) {
        await db.query(`insert into memberships (org_id, user_id, role, created_at) values ($1, $2, $3, now() - interval '59 days')`, [
          orgId,
          userIds.get(email),
          role,
        ]);
      }
      const siteIds: string[] = [];
      for (const [name, code] of org.sites) {
        const { rows } = await db.query<{ id: string }>('insert into sites (org_id, name, code) values ($1, $2, $3) returning id', [orgId, name, code]);
        siteIds.push(rows[0]!.id);
      }

      const reporters = org.members.filter(([, r]) => r !== 'viewer').map(([e]) => userIds.get(e)!);
      const assignees = org.members.filter(([, r]) => r !== 'viewer').map(([e]) => userIds.get(e)!);
      const count = orgIndex === 0 ? 72 : 18;
      for (let n = 1; n <= count; n++) {
        const [title, description, category, severity] = pick(TEMPLATES);
        const ageDays = Math.floor(rand() * 30);
        const createdAt = new Date(Date.now() - ageDays * 86_400_000 - Math.floor(rand() * 8) * 3_600_000);
        const roll = rand();
        // Older items are more likely to be finished.
        let status: Status = 'open';
        if (category === 'positive') status = 'closed';
        else if (ageDays > 18) status = roll < 0.7 ? 'closed' : roll < 0.85 ? 'resolved' : 'in_progress';
        else if (ageDays > 6) status = roll < 0.35 ? 'closed' : roll < 0.55 ? 'resolved' : roll < 0.8 ? 'in_progress' : 'open';
        else status = roll < 0.15 ? 'resolved' : roll < 0.45 ? 'in_progress' : 'open';

        const dueDays = { low: 30, medium: 14, high: 7, critical: 1 }[severity];
        const dueAt = new Date(createdAt.getTime() + dueDays * 86_400_000);
        const resolvedAt =
          status === 'resolved' || status === 'closed'
            ? new Date(Math.min(Date.now() - 3_600_000, createdAt.getTime() + (0.2 + rand() * dueDays) * 86_400_000))
            : null;
        const assigneeId = status === 'open' && rand() < 0.4 ? null : pick(assignees);
        const reporter = pick(reporters);
        const { rows } = await db.query<{ id: string }>(
          `insert into observations (org_id, number, site_id, title, description, category, severity, status,
             reported_by, assignee_id, due_at, resolved_at, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, coalesce($12::timestamptz, $13::timestamptz)) returning id`,
          [orgId, n, pick(siteIds), title, description, category, severity, status, reporter, assigneeId, dueAt, resolvedAt, createdAt],
        );
        const obsId = rows[0]!.id;
        await db.query(
          `insert into audit_log (org_id, actor_id, action, entity_type, entity_id, data, created_at)
           values ($1, $2, 'observation.created', 'observation', $3, $4, $5)`,
          [orgId, reporter, obsId, JSON.stringify({ ref: `OBS-${n}`, severity, title }), createdAt],
        );
        if (rand() < 0.45) {
          await db.query(
            `insert into comments (org_id, observation_id, author_id, body, created_at) values ($1, $2, $3, $4, $5)`,
            [orgId, obsId, pick(assignees), pick(['Barricaded the area for now.', 'Spoke to the crew lead; briefing tomorrow.', 'Parts ordered, ETA two days.', 'Photo added to the daily report.']), new Date(createdAt.getTime() + 3_600_000)],
          );
        }
      }
      await db.query('update orgs set obs_seq = $2 where id = $1', [orgId, count]);
      log(`seeded ${org.name}: ${org.members.length} members, ${siteIds.length} sites, ${count} observations`);
    }
    await db.query('commit');
    log(`demo password for every account: ${DEMO_PASSWORD}`);
  } catch (err) {
    await db.query('rollback');
    throw err;
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    console.error('MIGRATION_DATABASE_URL is required');
    process.exit(1);
  }
  seed(url).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
