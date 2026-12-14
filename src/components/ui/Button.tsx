import React from 'react';

interface Props extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  // danger-quiet is for a destructive action that lives in a row: the same action as danger,
  // without the fill. A table where every row's loudest control destroys something invites the
  // wrong click, and the weight belongs in the confirmation dialog, which names the record and
  // asks - louder than a red rectangle you can hit by accident.
  variant?: 'primary' | 'outline' | 'danger' | 'danger-quiet';
  size?: 'sm' | 'md';
}

export function Button({ variant = 'primary', size = 'md', className = '', ...rest }: Props) {
  const v = variant === 'primary' ? 'btn-primary'
    : variant === 'danger' ? 'btn-danger'
    : variant === 'danger-quiet' ? 'btn-danger-quiet'
    : 'btn-outline';
  const s = size === 'sm' ? 'btn-sm' : '';
  return <button className={`btn ${v} ${s} ${className}`} {...rest} />;
}
