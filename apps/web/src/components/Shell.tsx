import {
  BookOutlined,
  InboxOutlined,
  KeyOutlined,
  MessageOutlined,
  QuestionCircleOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { Alert, Avatar, Badge, Button, Layout, Menu, Modal, Skeleton, Tag, Tooltip } from 'antd';
import { Suspense, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { useProposals, useStatus } from '../api/queries.ts';
import { usePreferences } from '../lib/preferences.tsx';
import { summarizeStatus } from '../lib/status.ts';
import { mockEnabled } from '../mock/enabled.ts';
import { AiKeySteps } from './AiKeyHelp.tsx';
import { Logo } from './Brand.tsx';
import { NameModal } from './NameModal.tsx';
import { NewProposalToaster } from './NewProposalToaster.tsx';

function NavMenu() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pending = useProposals('pending').data?.items.length ?? 0;
  const section = pathname.split('/')[1] ?? '';
  const selected = section === '' || section === 'articles' ? '/' : `/${section}`;

  const items = [
    { key: '/', icon: <BookOutlined />, label: 'Library' },
    { key: '/ask', icon: <MessageOutlined />, label: 'Ask' },
    {
      key: '/review',
      icon: <InboxOutlined />,
      label: (
        <span className="kb-nav-badge">
          Review queue
          <Badge count={pending} />
        </span>
      ),
    },
    { key: '/changes', icon: <SwapOutlined />, label: 'Changes' },
    { key: '/gaps', icon: <QuestionCircleOutlined />, label: 'Knowledge gaps' },
  ];

  return (
    <Menu
      mode="inline"
      selectedKeys={[selected]}
      items={items}
      className="kb-menu"
      onClick={({ key }) => void navigate(key)}
    />
  );
}

function StatusIndicator() {
  const { data, isError } = useStatus();
  const { label, color } = summarizeStatus(data, isError);
  return (
    <span className="kb-status" role="status">
      <span className="kb-dot" style={{ background: color }} />
      {label}
    </span>
  );
}

function AiBanner() {
  const [help, setHelp] = useState(false);
  const llmConfigured = useStatus().data?.llmConfigured;
  if (llmConfigured !== false) return null;
  return (
    <>
      <Alert
        showIcon
        banner
        type="warning"
        icon={<KeyOutlined />}
        title={
          <span>
            <b>AI isn’t configured.</b> Library, editor and history work. Ask and proposal
            generation are paused until an API key is added.
          </span>
        }
        action={
          <Button size="small" type="link" onClick={() => setHelp(true)}>
            How to add a key
          </Button>
        }
      />
      <Modal open={help} onCancel={() => setHelp(false)} footer={null} title="Add an API key">
        <AiKeySteps />
      </Modal>
    </>
  );
}

export function Shell() {
  const { reviewer } = usePreferences();
  const [collapsed, setCollapsed] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const initials = (reviewer ?? '?')
    .split(/\s+/)
    .map((word) => word[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <Layout className="kb-shell">
      <Layout.Sider
        width={236}
        collapsedWidth={64}
        collapsed={collapsed}
        breakpoint="lg"
        onBreakpoint={setCollapsed}
        trigger={null}
        theme="light"
        className="kb-sider"
      >
        <div className="kb-brand">
          <Logo compact={collapsed} />
        </div>
        <NavMenu />
      </Layout.Sider>
      <Layout>
        <AiBanner />
        <Layout.Header className="kb-header">
          <span className="kb-muted">Support enablement</span>
          <div className="kb-row">
            {mockEnabled() && (
              <Tooltip title="Sample data held in this tab. Add ?mock=0 to the URL to use the API.">
                <Tag color="gold">Mock data</Tag>
              </Tooltip>
            )}
            <StatusIndicator />
            <Button
              type="text"
              className="kb-reviewer"
              aria-label="Change your name"
              onClick={() => setEditingName(true)}
            >
              <Avatar size={28}>{initials}</Avatar>
              <span>{reviewer}</span>
            </Button>
          </div>
        </Layout.Header>
        <Layout.Content>
          <Suspense fallback={<Skeleton active className="kb-page" />}>
            <Outlet />
          </Suspense>
        </Layout.Content>
      </Layout>
      <NameModal editing={editingName} onClose={() => setEditingName(false)} />
      <NewProposalToaster />
    </Layout>
  );
}
