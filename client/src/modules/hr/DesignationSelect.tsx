import { useDesignations } from '../../api/people';
import { Input, Select } from '../../shared/components';

/**
 * Picks a designation from the org's ladder (CEO → CTO → HR Manager → …).
 * Only rungs below the caller's own level are offered, since the server
 * refuses the rest. Falls back to a free-text box when the ladder isn't
 * available on this server yet.
 */
export function DesignationSelect({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const { data } = useDesignations();
  if (!data?.available || !data.data.length) {
    return <Input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} />;
  }
  const allowed = data.data.filter(d => d.canEdit);
  const onLadder = data.data.some(d => d.name.toLowerCase() === value.trim().toLowerCase());
  return (
    <Select value={value} onChange={e => onChange(e.target.value)}>
      <option value="">— none —</option>
      {value && !onLadder && <option value={value}>{value} (not on the ladder)</option>}
      {data.data.map(d => (
        <option key={d.id} value={d.name} disabled={!d.canEdit && d.name !== value}>
          {`L${d.level} · ${d.name}`}
        </option>
      ))}
      {!allowed.length && <option disabled>Your own designation must be set before you can assign one</option>}
    </Select>
  );
}
