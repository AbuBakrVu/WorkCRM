import { LayoutDashboard, FolderKanban, Ticket, Building2, Handshake, Wallet, Monitor, Wrench, Route as RouteIcon } from 'lucide-react';

// Разделы меню. manager — виден только менеджеру и администратору
export const NAV = [
  { section: 'Управление', items: [
    { to: '/', label: 'Дашборд', icon: LayoutDashboard, end: true },
    { to: '/projects', label: 'Проекты', icon: FolderKanban },
    { to: '/roadmaps', label: 'Дорожные карты', icon: RouteIcon },
  ] },
  { section: 'Обслуживание', items: [
    { to: '/tickets', label: 'Заявки', icon: Ticket, badge: 'tickets' },
    { to: '/service', label: 'Абонентка', icon: Wrench },
    { to: '/infra', label: 'ИТ-инфраструктура', icon: Monitor },
  ] },
  { section: 'Продажи', items: [
    { to: '/clients', label: 'Клиенты', icon: Building2 },
    { to: '/pipeline', label: 'Воронка сделок', icon: Handshake },
  ] },
  { section: 'Деньги', manager: true, items: [
    { to: '/finance', label: 'Финансы', icon: Wallet, badge: 'invoices' },
  ] },
];

// Всё, что администратор может скрыть у сотрудника («Настройки → Команда»); ключ — адрес раздела
export const MENU_ITEMS = [...NAV.flatMap((s) => s.items.map((i) => ({ to: i.to, label: i.label, manager: !!s.manager }))), { to: '/settings', label: 'Настройки организации' }];

// Доступен ли раздел: пункт меню, поиск и открытие по ссылке (guard в App.jsx). API раздела этим не закрывается. Администратор видит всё
export const menuVisible = (user, to) => user.role === 'admin'
  || (!(user.hidden_menu || []).includes(to) && (user.role === 'manager' || !MENU_ITEMS.find((i) => i.to === to)?.manager));

// Куда попадает сотрудник, у которого скрыт дашборд
export const homePath = (user) => MENU_ITEMS.find((i) => menuVisible(user, i.to))?.to || '/settings/profile';
