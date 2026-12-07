import { ThunderboltOutlined } from '@ant-design/icons';
import { App, Button } from 'antd';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';

import { useProposals } from '../api/queries.ts';
import { changeCode, plural } from '../lib/format.ts';
import { newProposalsByChange } from '../lib/status.ts';

/** "2 new proposals from CHG-002": compares each poll of the pending queue with what was seen. */
export function NewProposalToaster() {
  const { data } = useProposals('pending');
  const { notification } = App.useApp();
  const navigate = useNavigate();
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!data) return;
    // The first load is the baseline, not news.
    if (seen.current) {
      for (const { change, count } of newProposalsByChange(seen.current, data.items)) {
        const key = `proposals-${change.id}`;
        notification.info({
          key,
          title: `${plural(count, 'new proposal')} from ${changeCode(change)}`,
          description: change.title,
          icon: <ThunderboltOutlined />,
          duration: 0,
          actions: (
            <Button
              size="small"
              type="primary"
              onClick={() => {
                notification.destroy(key);
                void navigate(`/review?change=${change.id}`);
              }}
            >
              Review now
            </Button>
          ),
        });
      }
    }
    seen.current = new Set([...(seen.current ?? []), ...data.items.map((item) => item.id)]);
  }, [data, notification, navigate]);

  return null;
}
