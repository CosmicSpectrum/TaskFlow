import {
  BookOutlined,
  InboxOutlined,
  KeyOutlined,
  MenuOutlined,
  MessageOutlined,
  MoonOutlined,
  QuestionCircleOutlined,
  SunOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { Avatar, Badge, Button, Drawer, Layout, Menu, Modal, Skeleton, Tag, Tooltip } from 'antd';
import { Suspense, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { useProposals, useStatus } from '../api/queries.ts';
import { usePreferences } from '../lib/preferences.tsx';
import { summarizeStatus } from '../lib/status.ts';
import { useBreakpoint } from '../lib/useBreakpoint.ts';
import { mockEnabled } from '../mock/enabled.ts';
import { ActionAlert } from './ActionAlert.tsx';
import { AiKeySteps } from './AiKeyHelp.tsx';
import { Logo } from './Brand.tsx';
import { NameModal } from './NameModal.tsx';
import { NewProposalToaster } from './NewProposalToaster.tsx';

function NavMenu({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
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
      // The collapsed rail has no room for a count, so the badge becomes a dot on the icon.
      icon: collapsed ? (
        <Badge dot={pending > 0}>
          <InboxOutlined />
        </Badge>
      ) : (
        <InboxOutlined />
      ),
      label: (
        <span className="kb-nav-badge">
          Review queue
          {!collapsed && <Badge count={pending} />}
        </span>
      ),
    },
    { key: '/changes', icon: <SwapOutlined />, label: 'Changes' },
    { key: '/gaps', icon: <QuestionCircleOutlined />, label: 'Knowledge gaps' },
  ];

  return (
    <Menu
      mode="inline"
      inlineCollapsed={collapsed}
      selectedKeys={[selected]}
      items={items}
      className="kb-menu"
      onClick={({ key }) => {
        onNavigate?.();
        void navigate(key);
      }}
    />
  );
}

function StatusIndicator({ compact }: { compact: boolean }) {
  const { data, isError } = useStatus();
  const { label, color, pulse } = summarizeStatus(data, isError);
  return (
    <Tooltip title={compact ? label : undefined}>
      <span
        className={compact ? 'kb-status compact' : 'kb-status'}
        role="status"
        aria-label={label}
      >
        <span className={pulse ? 'kb-dot pulse' : 'kb-dot'} style={{ background: color, color }} />
        {!compact && label}
      </span>
    </Tooltip>
  );
}

function AiBanner() {
  const [help, setHelp] = useState(false);
  const llmConfigured = useStatus().data?.llmConfigured;
  if (llmConfigured !== false) return null;
  return (
    <>
      <ActionAlert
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
  const breakpoint = useBreakpoint();
  const mobile = breakpoint === 'mobile';
  const { reviewer, mode, toggleMode } = usePreferences();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const initials = (reviewer ?? '?')
    .split(/\s+/)
    .map((word) => word[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <Layout className="kb-shell">
      {!mobile && (
        <Layout.Sider
          width={236}
          collapsedWidth={72}
          collapsed={breakpoint === 'tablet'}
          theme="light"
          className="kb-sider"
        >
          <div className="kb-brand">
            <Logo compact={breakpoint === 'tablet'} />
          </div>
          <NavMenu collapsed={breakpoint === 'tablet'} />
        </Layout.Sider>
      )}
      <Layout>
        <AiBanner />
        <Layout.Header className="kb-header">
          {mobile ? (
            <div className="kb-row">
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="Open menu"
                onClick={() => setMenuOpen(true)}
              />
              <Logo compact />
            </div>
          ) : (
            <span className="kb-muted">Support enablement</span>
          )}
          <div className="kb-row">
            {mockEnabled() && (
              <Tooltip title="Sample data held in this tab. Add ?mock=0 to the URL to use the API.">
                <Tag color="gold">Mock data</Tag>
              </Tooltip>
            )}
            <StatusIndicator compact={mobile} />
            <Button
              type="text"
              aria-label={mode === 'dark' ? 'Use light theme' : 'Use dark theme'}
              icon={mode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
              onClick={toggleMode}
            />
            <Button
              type="text"
              className="kb-reviewer"
              aria-label="Change your name"
              onClick={() => setEditingName(true)}
            >
              <Avatar size={28}>{initials}</Avatar>
              {!mobile && <span>{reviewer}</span>}
            </Button>
          </div>
        </Layout.Header>
        <Layout.Content>
          <Suspense fallback={<Skeleton active className="kb-page" />}>
            <Outlet />
          </Suspense>
        </Layout.Content>
      </Layout>
      <Drawer
        placement="left"
        open={mobile && menuOpen}
        onClose={() => setMenuOpen(false)}
        size={270}
        title={<Logo />}
        styles={{ body: { padding: 0 } }}
      >
        <NavMenu collapsed={false} onNavigate={() => setMenuOpen(false)} />
      </Drawer>
      <NameModal editing={editingName} onClose={() => setEditingName(false)} />
      <NewProposalToaster />
    </Layout>
  );
}
