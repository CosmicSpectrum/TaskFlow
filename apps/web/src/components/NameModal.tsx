import { LIMITS } from '@kb/shared';
import { Button, Form, Input, Modal } from 'antd';

import { usePreferences } from '../lib/preferences.tsx';
import { LogoMark } from './Brand.tsx';

/** First-visit "What's your name?" modal, also used to change the name later. */
export function NameModal({ editing, onClose }: { editing: boolean; onClose: () => void }) {
  const { reviewer, setReviewer } = usePreferences();
  const firstVisit = reviewer === null;
  return (
    <Modal
      open={firstVisit || editing}
      onCancel={onClose}
      closable={!firstVisit}
      keyboard={!firstVisit}
      mask={{ closable: false }}
      footer={null}
      destroyOnHidden
      centered
      width={420}
    >
      <div className="kb-welcome">
        <LogoMark size={52} />
        <h2>{firstVisit ? 'Welcome to TaskFlow Knowledge Brain' : 'Change your name'}</h2>
        <p>Your name is shown next to the proposals you accept or reject. No login needed.</p>
      </div>
      <Form<{ name: string }>
        layout="vertical"
        initialValues={{ name: reviewer ?? '' }}
        onFinish={({ name }) => {
          setReviewer(name.trim());
          onClose();
        }}
      >
        <Form.Item
          name="name"
          label="What’s your name?"
          rules={[{ required: true, whitespace: true, message: 'Please enter your name' }]}
        >
          <Input size="large" maxLength={LIMITS.personNameMaxChars} autoFocus />
        </Form.Item>
        <Button type="primary" htmlType="submit" size="large" block>
          Continue
        </Button>
      </Form>
    </Modal>
  );
}
