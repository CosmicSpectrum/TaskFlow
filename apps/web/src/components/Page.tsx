import { ReloadOutlined } from '@ant-design/icons';
import { Button, Result } from 'antd';
import { type ReactNode, useEffect } from 'react';

import { ApiError } from '../api/client.ts';

interface PageProps {
  title: ReactNode;
  subtitle?: ReactNode;
  extra?: ReactNode;
  narrow?: boolean;
  /** Shown above the title. */
  breadcrumb?: ReactNode;
  /** Browser tab title. */
  documentTitle: string;
  children: ReactNode;
}

export function Page({
  title,
  subtitle,
  extra,
  narrow,
  breadcrumb,
  documentTitle,
  children,
}: PageProps) {
  useEffect(() => {
    document.title = `${documentTitle} · Knowledge Brain`;
  }, [documentTitle]);
  return (
    <div className={narrow ? 'kb-page narrow' : 'kb-page'}>
      {breadcrumb}
      <div className="kb-page-head">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {extra}
      </div>
      {children}
    </div>
  );
}

export function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const notFound = error instanceof ApiError && error.code === 'NOT_FOUND';
  return (
    <Result
      status={notFound ? '404' : 'warning'}
      title={notFound ? 'Not found' : 'Couldn’t load this'}
      subTitle={error.message}
      extra={
        !notFound && (
          <Button icon={<ReloadOutlined />} onClick={onRetry}>
            Try again
          </Button>
        )
      }
    />
  );
}
