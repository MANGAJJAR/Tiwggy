import { useEffect, useState } from 'react';
import { api, rupees, type CartItem } from './api';
import { VegMark } from './bits';
import { Food } from './Food';

interface GroupDish { dish_id: string; name: string; price: number; veg_type: string; allergens: string[]; spice_level: number }
interface Group { host: string; restaurant: { name: string; cuisine: string } | null; items: CartItem[]; total: number; menu: GroupDish[]; limits: { diet: string; avoid_allergens: string[] } }

export function GroupPage({ code }: { code: string }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [name, setName] = useState(() => localStorage.getItem('group-name') ?? '');
  const [message, setMessage] = useState('');
  useEffect(() => {
    const load = () => api<Group>(`/group/${code}`).then(setGroup, (e) => { setGroup(null); setMessage(e.message); });
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [code]);
  async function add(d: GroupDish) {
    if (!name.trim()) return setMessage('Enter your name first, so your friends know who added what.');
    localStorage.setItem('group-name', name);
    try { setGroup(await api<Group>(`/group/${code}/items`, 'POST', { dish_id: d.dish_id, name })); setMessage(`Added ${d.name}.`); } catch (e) { setMessage((e as Error).message); }
  }
  if (!group) return <main className="group"><h1>{message || 'Opening the group order'}</h1></main>;
  return (
    <main className="group">
      <h1>{group.host} is ordering from {group.restaurant?.name ?? 'Twiggy'}</h1>
      {group.restaurant ? <p>Add what you want. {group.host} places the order. Dishes that break {group.host}’s diet or allergies are not shown.</p> : <p>{group.host} has not picked a restaurant yet. This page updates by itself.</p>}
      <label className="group-name">Your name<input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} /></label>
      {message && <p className="note" role="status">{message}</p>}
      {group.items.length > 0 && <p className="group-cart">In the cart: {group.items.map((i) => `${i.quantity} × ${i.name}${i.added_by ? ` (${i.added_by})` : ''}`).join(', ')}. Total {rupees(group.total)}.</p>}
      <ul className="menu">
        {group.menu.map((d) => (
          <li key={d.dish_id}><Food name={d.name} /><span>{d.name} <VegMark type={d.veg_type} />{d.allergens.length > 0 && <small>Contains {d.allergens.join(', ').replaceAll('_', ' ')}</small>}</span><span className="amount">{rupees(d.price)}</span><button aria-label={`Add ${d.name}`} onClick={() => add(d)}>Add</button></li>
        ))}
      </ul>
    </main>
  );
}
