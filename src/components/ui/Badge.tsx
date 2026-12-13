import React from 'react';

type Tone = 'primary' | 'green' | 'red' | 'amber' | 'blue' | 'gray';

// The tone a caller names is a UI label; the class it lands on carries the token's own
// name, so there is one name per state in the stylesheet.
const CLASS: Record<Tone, string> = {
  primary: 'b-primary', green: 'b-ok', red: 'b-bad', amber: 'b-warn', blue: 'b-primary', gray: 'b-gray',
};

export function Badge({ tone = 'gray', children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className={`badge ${CLASS[tone]}`}>{children}</span>;
}
