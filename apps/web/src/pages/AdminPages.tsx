import { canChangeRole, canInviteAs, ROLES, type Role } from '@fieldwatch/shared';
import { Check, Copy, MapPin, Plus, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Avatar, Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, timeAgo } from '../components/ui';
import { ApiError } from '../lib/api';
import { Can, useAuth, useSession } from '../lib/auth';
import { useAudit, useChangeRole, useCreateSite, useInvite, useInvites, useMembers, useRemoveMember, useRevokeInvite, useSites } from '../lib/queries';
import { useToast } from '../lib/toast';

export function SitesPage() {
  const sites = useSites();
  const create = useCreateSite();
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.get('welcome') === '1');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync({ name, code });
    setName('');
    setCode('');
    setOpen(false);
  };

  return (
    <>
      <PageHeader
        title="Sites"
        subtitle="Locations your teams inspect. Every observation belongs to one."
        actions={
          <Can permission="site:manage">
            <Button variant="primary" onClick={() => setOpen(true)}>
              <Plus className="size-4" /> Add site
            </Button>
          </Can>
        }
      />
      {sites.isLoading ? (
        <Spinner />
      ) : sites.data?.length === 0 ? (
        <Empty title="No sites yet" body="Add your first site to start reporting observations." />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sites.data?.map((s) => (
            <Card key={s.id} className="flex items-center gap-4 p-5">
              <span className="flex size-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <MapPin className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{s.name}</p>
                <p className="font-mono text-xs text-slate-500">{s.code}</p>
              </div>
              <div className="text-right">
                <p className="text-lg font-semibold tabular-nums">{s.openCount}</p>
                <p className="text-xs text-slate-500">open</p>
              </div>
            </Card>
          ))}
        </div>
      )}
      {open && (
        <Modal title={params.get('welcome') ? 'Welcome! Add your first site' : 'Add a site'} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-4">
            <Field label="Name">
              <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="North Tower" />
            </Field>
            <Field label="Short code" hint="2-12 letters or digits, shown on cards">
              <Input required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="NT" />
            </Field>
            <ErrorNote error={create.error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={create.isPending}>
                Add site
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including managing admins',
  admin: 'Assign, close, manage sites and people',
  inspector: 'Report, work on and resolve their items',
  viewer: 'Read-only access',
};

export function TeamPage() {
  const session = useSession();
  const { can } = useAuth();
  const members = useMembers();
  const invites = useInvites(can('member:manage'));
  const changeRole = useChangeRole();
  const remove = useRemoveMember();
  const revoke = useRevokeInvite();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const me = session.org.role;

  const onRoleChange = (userId: string, role: Role) =>
    changeRole.mutate({ userId, role }, { onError: (err) => toast({ title: 'Role not changed', body: (err as Error).message, tone: 'error' }) });

  return (
    <>
      <PageHeader
        title="Team"
        subtitle={`People in ${session.org.name} and what they can do.`}
        actions={
          <Can permission="member:manage">
            <Button variant="primary" onClick={() => setInviting(true)}>
              <UserPlus className="size-4" /> Invite
            </Button>
          </Can>
        }
      />
      {members.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-slate-100">
          {members.data?.map((m) => {
            const options = ROLES.filter((r) => r === m.role || canChangeRole(me, m.role, r));
            return (
              <div key={m.userId} className="flex flex-wrap items-center gap-4 px-5 py-4" data-testid="member-row">
                <Avatar name={m.name} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {m.name} {m.userId === session.user.id && <span className="text-xs font-normal text-slate-400">(you)</span>}
                  </p>
                  <p className="text-sm text-slate-500">{m.email}</p>
                </div>
                {options.length > 1 && m.userId !== session.user.id ? (
                  <Select className="w-36" value={m.role} onChange={(e) => onRoleChange(m.userId, e.target.value as Role)} aria-label={`Role for ${m.name}`}>
                    {options.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="w-36 text-sm text-slate-600 capitalize" title={ROLE_HELP[m.role]}>
                    {m.role}
                  </span>
                )}
                {can('member:manage') && m.userId !== session.user.id && options.length > 1 && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      if (confirm(`Remove ${m.name} from ${session.org.name}? Their open items become unassigned.`)) remove.mutate(m.userId);
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
            );
          })}
        </Card>
      )}

      {can('member:manage') && (invites.data?.length ?? 0) > 0 && (
        <>
          <h2 className="mt-8 mb-3 text-sm font-semibold">Pending invites</h2>
          <Card className="divide-y divide-slate-100">
            {invites.data?.map((i) => (
              <div key={i.id} className="flex items-center gap-4 px-5 py-3 text-sm">
                <span className="flex-1 font-medium">{i.email}</span>
                <span className="text-slate-500 capitalize">{i.role}</span>
                <span className="text-slate-400">invited by {i.invitedBy.name}</span>
                <Button size="sm" variant="ghost" onClick={() => revoke.mutate(i.id)}>
                  Revoke
                </Button>
              </div>
            ))}
          </Card>
        </>
      )}

      <h2 className="mt-8 mb-3 text-sm font-semibold">What each role can do</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ROLES.map((r) => (
          <Card key={r} className="p-4">
            <p className="font-medium capitalize">{r}</p>
            <p className="mt-1 text-sm text-slate-500">{ROLE_HELP[r]}</p>
          </Card>
        ))}
      </div>

      {inviting && <InviteModal onClose={() => setInviting(false)} />}
    </>
  );
}

function InviteModal({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const invite = useInvite();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Exclude<Role, 'owner'>>('inspector');
  const [copied, setCopied] = useState(false);
  const roles = (['admin', 'inspector', 'viewer'] as const).filter((r) => canInviteAs(session.org.role, r));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await invite.mutateAsync({ email, role });
  };

  return (
    <Modal title="Invite someone" onClose={onClose}>
      {invite.data ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Invite created for <span className="font-medium">{invite.data.email}</span>. Email delivery isn't wired up in this demo, so share this link
            with them. It works once and expires in 7 days.
          </p>
          <div className="flex gap-2">
            <Input readOnly value={invite.data.acceptUrl} onFocus={(e) => e.target.select()} aria-label="Invite link" />
            <Button
              onClick={() => {
                void navigator.clipboard?.writeText(invite.data.acceptUrl);
                setCopied(true);
              }}
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </Button>
          </div>
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email">
            <Input type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Role" hint={ROLE_HELP[role]}>
            <Select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </Field>
          <ErrorNote error={invite.error instanceof ApiError ? invite.error : null} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={invite.isPending}>
              Create invite link
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const ACTION_TEXT: Record<string, string> = {
  'org.created': 'created the organisation',
  'observation.created': 'reported',
  'observation.updated': 'edited',
  'observation.transitioned': 'moved',
  'observation.assigned': 'reassigned',
  'comment.created': 'commented on',
  'site.created': 'added site',
  'site.updated': 'updated site',
  'member.invited': 'invited',
  'member.joined': 'joined',
  'member.role_changed': 'changed a role',
  'member.removed': 'removed a member',
  'invite.revoked': 'revoked an invite',
};

function describe(data: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof data.ref === 'string') parts.push(data.ref);
  if (typeof data.from === 'string' && typeof data.to === 'string') parts.push(`${data.from} → ${data.to}`);
  if (typeof data.email === 'string') parts.push(data.email);
  if (typeof data.name === 'string') parts.push(data.name);
  if (typeof data.title === 'string') parts.push(`“${data.title}”`);
  return parts.join(' · ');
}

export function AuditPage() {
  const audit = useAudit();
  const items = audit.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader title="Audit log" subtitle="Append-only. The application's database role can insert rows but never edit or delete them." />
      {audit.isLoading ? (
        <Spinner />
      ) : (
        <Card className="divide-y divide-slate-100">
          {items.map((a) => (
            <div key={a.id} className="flex items-start gap-3 px-5 py-3 text-sm">
              <Avatar name={a.actor?.name ?? 'System'} size="sm" />
              <div className="min-w-0 flex-1">
                <p>
                  <span className="font-medium">{a.actor?.name ?? 'System'}</span> {ACTION_TEXT[a.action] ?? a.action}{' '}
                  {a.entityType === 'observation' && a.entityId ? (
                    <Link className="text-indigo-600 hover:underline" to={`/observations/${a.entityId}`}>
                      {describe(a.data)}
                    </Link>
                  ) : (
                    <span className="text-slate-600">{describe(a.data)}</span>
                  )}
                </p>
                <p className="font-mono text-xs text-slate-400">{a.action}</p>
              </div>
              <span className="shrink-0 text-xs text-slate-400">{timeAgo(a.createdAt)}</span>
            </div>
          ))}
          {audit.hasNextPage && (
            <div className="p-3 text-center">
              <Button onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
                Load older
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
