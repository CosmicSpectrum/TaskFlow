import { Alert, type AlertProps } from 'antd';

import { useBreakpoint } from '../lib/useBreakpoint.ts';

/** Alert whose action moves under the text on mobile, so the message isn't squeezed. */
export function ActionAlert({ action, description, className, ...props }: AlertProps) {
  const stack = useBreakpoint() === 'mobile' && Boolean(action);
  return (
    <Alert
      showIcon
      {...props}
      className={['kb-alert', className].filter(Boolean).join(' ')}
      action={stack ? undefined : action}
      description={
        stack ? (
          <>
            {description}
            <div className="kb-alert-actions">{action}</div>
          </>
        ) : (
          description
        )
      }
    />
  );
}
