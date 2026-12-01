import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import './PasswordInput.css';

export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [visible, setVisible] = useState(false);
  const action = visible ? 'Hide password' : 'Show password';
  return <span className="password-input">
    <input {...props} type={visible ? 'text' : 'password'}/>
    <button className="password-visibility" type="button" disabled={props.disabled}
      aria-label={action} aria-pressed={visible} title={action}
      onClick={() => setVisible(value => !value)}>
      {visible ? <EyeOff size={19} aria-hidden="true"/> : <Eye size={19} aria-hidden="true"/>}
    </button>
  </span>;
}
