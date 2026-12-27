import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useApp } from '../lib/store';
import { homePath } from '../lib/menu';
import { Card, Empty } from './ui';

// Вместо раздела, который администратор скрыл у сотрудника
export default function NoAccess() {
  const { user } = useApp();
  return <Card><Empty icon={Lock} title="Раздел недоступен" text="Администратор закрыл вам этот раздел. Если он нужен для работы, обратитесь к администратору CRM."
    action={<Link className="chip" to={homePath(user)}>Вернуться в CRM</Link>} /></Card>;
}
