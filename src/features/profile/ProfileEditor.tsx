import { useState, type FormEvent, type ReactNode } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import type { SkillLevel } from '@/services/contract';
import { PROFILE_LIMITS as L, SKILL_LEVELS, describeIssue, validateMyProfile } from '../../../shared/profile';
import { SKILL_LEVEL_LABELS, toPayload, type ProfileFormState } from './profileForm';

const LEVEL_OPTIONS = SKILL_LEVELS.map((level) => ({ value: level, label: SKILL_LEVEL_LABELS[level] }));

const counter = (value: string, max: number) => `${value.length}/${max}`;

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

/**
 * Edit form for My Profile. Validates with the same schema the API uses, so limits and
 * messages match the server; the server still re-validates everything on save.
 */
export function ProfileEditor({
  initial,
  isSaving,
  serverError,
  showPhoneHint,
  onSave,
  onCancel,
}: {
  initial: ProfileFormState;
  isSaving: boolean;
  serverError: string | null;
  showPhoneHint: boolean;
  onSave: (form: ProfileFormState) => void;
  onCancel: (dirty: boolean) => void;
}) {
  const [form, setForm] = useState<ProfileFormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [newSkill, setNewSkill] = useState<{ name: string; level: SkillLevel }>({ name: '', level: 'INTERMEDIATE' });
  const [skillError, setSkillError] = useState<string | null>(null);

  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  function set<K extends keyof ProfileFormState>(key: K, value: ProfileFormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }
  function setItem<K extends 'experience' | 'education'>(
    key: K,
    index: number,
    patch: Partial<ProfileFormState[K][number]>,
  ) {
    setForm((f) => ({ ...f, [key]: f[key].map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }
  function removeItem(key: 'skills' | 'experience' | 'education', index: number) {
    setForm((f) => ({ ...f, [key]: f[key].filter((_, i) => i !== index) }));
    setErrors({}); // positions shift; stale per-item messages would point at the wrong entry
  }

  function addSkill() {
    const name = newSkill.name.trim();
    if (!name) return setSkillError('Enter a skill name.');
    if (name.length > L.skillName) return setSkillError(`Skill name must be at most ${L.skillName} characters.`);
    if (form.skills.length >= L.skills) return setSkillError(`Add at most ${L.skills} skills.`);
    if (form.skills.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      return setSkillError(`"${name}" is already listed.`);
    }
    set('skills', [...form.skills, { name, level: newSkill.level }]);
    setNewSkill({ name: '', level: newSkill.level });
    setSkillError(null);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const result = validateMyProfile(toPayload(form));
    if (!result.ok) {
      setErrors(result.fieldErrors);
      setSummary(result.message);
      return;
    }
    setErrors({});
    setSummary(null);
    onSave(form);
  }

  const err = (key: string) => errors[key];
  const listError = (key: string) => (errors[key] ? describeIssue({ path: [key], message: errors[key] }) : undefined);

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4" aria-label="Edit profile">
      {summary && (
        <Alert tone="error" title="Please fix the highlighted fields">
          {summary}
        </Alert>
      )}
      {serverError && !summary && (
        <Alert tone="error" title="Profile not saved">
          {serverError}
        </Alert>
      )}

      <Section title="Basics" description="How you appear to the founders and your interviewers.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Full name"
            value={form.fullName}
            maxLength={L.fullName}
            onChange={(e) => set('fullName', e.target.value)}
            error={err('fullName')}
            autoComplete="name"
            required
          />
          <Input
            label="Headline"
            value={form.headline}
            maxLength={L.headline}
            placeholder="e.g. Backend engineer preparing for senior roles"
            onChange={(e) => set('headline', e.target.value)}
            hint={counter(form.headline, L.headline)}
            error={err('headline')}
          />
          <Input
            label="Location"
            value={form.location}
            maxLength={L.location}
            placeholder="City, Country"
            onChange={(e) => set('location', e.target.value)}
            error={err('location')}
          />
          <Input
            label="Years of experience"
            type="number"
            inputMode="numeric"
            min={0}
            max={L.yearsExperienceMax}
            value={form.yearsExperience}
            onChange={(e) => set('yearsExperience', e.target.value)}
            error={err('yearsExperience')}
          />
          <Input
            label="Phone (optional)"
            type="tel"
            value={form.phone}
            maxLength={L.phone}
            onChange={(e) => set('phone', e.target.value)}
            hint={showPhoneHint ? 'Only founders and co-founders can see your number.' : undefined}
            error={err('phone')}
            autoComplete="tel"
          />
          <Input
            label="Preferred timezone (IANA)"
            value={form.timezone}
            placeholder="Asia/Kolkata"
            onChange={(e) => set('timezone', e.target.value)}
            error={err('timezone')}
          />
        </div>
      </Section>

      <Section title="Links" description="Full https:// links only.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Resume link"
            type="url"
            placeholder="https://drive.google.com/…"
            value={form.resumeUrl}
            maxLength={L.url}
            onChange={(e) => set('resumeUrl', e.target.value)}
            error={err('resumeUrl')}
          />
          <Input
            label="LinkedIn"
            type="url"
            placeholder="https://www.linkedin.com/in/you"
            value={form.linkedinUrl}
            maxLength={L.url}
            onChange={(e) => set('linkedinUrl', e.target.value)}
            error={err('linkedinUrl')}
          />
          <Input
            label="GitHub"
            type="url"
            placeholder="https://github.com/you"
            value={form.githubUrl}
            maxLength={L.url}
            onChange={(e) => set('githubUrl', e.target.value)}
            error={err('githubUrl')}
          />
          <Input
            label="Portfolio"
            type="url"
            placeholder="https://you.dev"
            value={form.portfolioUrl}
            maxLength={L.url}
            onChange={(e) => set('portfolioUrl', e.target.value)}
            error={err('portfolioUrl')}
          />
        </div>
      </Section>

      <Section title="About">
        <Textarea
          label="About you"
          rows={5}
          value={form.bio}
          maxLength={L.bio}
          onChange={(e) => set('bio', e.target.value)}
          hint={counter(form.bio, L.bio)}
          error={err('bio')}
        />
      </Section>

      <Section title="Skills" description={`Up to ${L.skills}, each with your level.`}>
        {form.skills.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label="Your skills">
            {form.skills.map((s, i) => (
              <li
                key={`${s.name}-${i}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface py-1 pl-3 pr-1 text-sm"
              >
                <span className="truncate text-ink">{s.name}</span>
                <select
                  aria-label={`Level for ${s.name}`}
                  value={s.level}
                  onChange={(e) =>
                    set(
                      'skills',
                      form.skills.map((x, j) => (j === i ? { ...x, level: e.target.value as SkillLevel } : x)),
                    )
                  }
                  className="h-7 rounded-full border border-input bg-background px-2 text-xs"
                >
                  {LEVEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => removeItem('skills', i)}
                  className="rounded-full p-1 text-ink-muted hover:bg-accent hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`Remove ${s.name}`}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {err(`skills.${i}.name`) && <span className="sr-only">{err(`skills.${i}.name`)}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">No skills yet. Add your first one below.</p>
        )}
        {Object.keys(errors)
          .filter((k) => k.startsWith('skills'))
          .map((k) => (
            <p key={k} role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {k === 'skills' ? listError('skills') : errors[k]}
            </p>
          ))}
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
          <Input
            label="New skill"
            value={newSkill.name}
            maxLength={L.skillName}
            placeholder="e.g. TypeScript"
            onChange={(e) => {
              setNewSkill({ ...newSkill, name: e.target.value });
              setSkillError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addSkill();
              }
            }}
            error={skillError ?? undefined}
          />
          <Select
            label="Level"
            options={LEVEL_OPTIONS}
            value={newSkill.level}
            onChange={(e) => setNewSkill({ ...newSkill, level: e.target.value as SkillLevel })}
          />
          <Button
            variant="secondary"
            onClick={addSkill}
            leftIcon={<Plus aria-hidden="true" />}
            className={skillError ? 'sm:mb-6' : undefined}
          >
            Add skill
          </Button>
        </div>
      </Section>

      <Section
        title="Experience"
        description={`Up to ${L.experience} roles. Leave the end month empty for a current role.`}
      >
        {listError('experience') && <Alert tone="error">{listError('experience')}</Alert>}
        {form.experience.map((x, i) => (
          <fieldset key={i} className="space-y-3 rounded-lg border border-border p-3 sm:p-4">
            <legend className="sr-only">Experience {i + 1}</legend>
            <div className="flex items-center justify-between gap-2">
              <p aria-hidden="true" className="text-sm font-semibold text-ink">
                Experience {i + 1}
              </p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => removeItem('experience', i)}
                leftIcon={<Trash2 aria-hidden="true" />}
                aria-label={`Remove experience ${i + 1}`}
              >
                Remove
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Company"
                value={x.company}
                maxLength={L.company}
                onChange={(e) => setItem('experience', i, { company: e.target.value })}
                error={err(`experience.${i}.company`)}
              />
              <Input
                label="Title"
                value={x.title}
                maxLength={L.jobTitle}
                onChange={(e) => setItem('experience', i, { title: e.target.value })}
                error={err(`experience.${i}.title`)}
              />
              <Input
                label="Start month"
                type="month"
                placeholder="YYYY-MM"
                value={x.startDate}
                onChange={(e) => setItem('experience', i, { startDate: e.target.value })}
                error={err(`experience.${i}.startDate`)}
              />
              <Input
                label="End month"
                type="month"
                placeholder="YYYY-MM"
                value={x.endDate}
                onChange={(e) => setItem('experience', i, { endDate: e.target.value })}
                hint="Empty means current role"
                error={err(`experience.${i}.endDate`)}
              />
            </div>
            <Textarea
              label="What you did"
              rows={3}
              value={x.description}
              maxLength={L.experienceDescription}
              onChange={(e) => setItem('experience', i, { description: e.target.value })}
              hint={counter(x.description, L.experienceDescription)}
              error={err(`experience.${i}.description`)}
            />
          </fieldset>
        ))}
        <Button
          variant="outline"
          disabled={form.experience.length >= L.experience}
          leftIcon={<Plus aria-hidden="true" />}
          onClick={() =>
            set('experience', [
              ...form.experience,
              { company: '', title: '', startDate: '', endDate: '', description: '' },
            ])
          }
        >
          Add experience
        </Button>
      </Section>

      <Section
        title="Education"
        description={`Up to ${L.education} entries. Leave the end year empty if still studying.`}
      >
        {listError('education') && <Alert tone="error">{listError('education')}</Alert>}
        {form.education.map((x, i) => (
          <fieldset key={i} className="space-y-3 rounded-lg border border-border p-3 sm:p-4">
            <legend className="sr-only">Education {i + 1}</legend>
            <div className="flex items-center justify-between gap-2">
              <p aria-hidden="true" className="text-sm font-semibold text-ink">
                Education {i + 1}
              </p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => removeItem('education', i)}
                leftIcon={<Trash2 aria-hidden="true" />}
                aria-label={`Remove education ${i + 1}`}
              >
                Remove
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Institution"
                value={x.institution}
                maxLength={L.institution}
                onChange={(e) => setItem('education', i, { institution: e.target.value })}
                error={err(`education.${i}.institution`)}
              />
              <Input
                label="Degree"
                value={x.degree}
                maxLength={L.degree}
                onChange={(e) => setItem('education', i, { degree: e.target.value })}
                error={err(`education.${i}.degree`)}
              />
              <Input
                label="Field of study"
                value={x.field}
                maxLength={L.field}
                onChange={(e) => setItem('education', i, { field: e.target.value })}
                error={err(`education.${i}.field`)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Start year"
                  type="number"
                  inputMode="numeric"
                  min={L.minYear}
                  max={L.maxYear}
                  value={x.startYear}
                  onChange={(e) => setItem('education', i, { startYear: e.target.value })}
                  error={err(`education.${i}.startYear`)}
                />
                <Input
                  label="End year"
                  type="number"
                  inputMode="numeric"
                  min={L.minYear}
                  max={L.maxYear}
                  value={x.endYear}
                  onChange={(e) => setItem('education', i, { endYear: e.target.value })}
                  error={err(`education.${i}.endYear`)}
                />
              </div>
            </div>
          </fieldset>
        ))}
        <Button
          variant="outline"
          disabled={form.education.length >= L.education}
          leftIcon={<Plus aria-hidden="true" />}
          onClick={() =>
            set('education', [
              ...form.education,
              { institution: '', degree: '', field: '', startYear: '', endYear: '' },
            ])
          }
        >
          Add education
        </Button>
      </Section>

      <div className="sticky bottom-16 z-10 flex flex-col-reverse gap-2 rounded-lg border border-border bg-surface-elevated p-3 shadow-sm sm:flex-row sm:justify-end md:bottom-4">
        <Button variant="outline" onClick={() => onCancel(dirty)} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="submit" isLoading={isSaving}>
          Save profile
        </Button>
      </div>
    </form>
  );
}
