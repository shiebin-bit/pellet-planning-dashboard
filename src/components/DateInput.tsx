import type { InputHTMLAttributes } from 'react';
import { dateLabel } from '../lib/format';
import './DateInput.css';

/** Keep the native date picker and keyboard entry, with an unambiguous resting label. */
export function DateInput({ value, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value: string }) {
  return <span className="readable-date-input"><input {...props} type="date" value={value}/><span aria-hidden="true">{value ? dateLabel(value, true) : 'Choose date'}</span></span>;
}
