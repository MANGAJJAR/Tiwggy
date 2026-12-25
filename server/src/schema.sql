create table if not exists users (
  id text primary key,
  email text unique,                     -- null for users minted by /api/eval/token
  name text not null,
  password_hash text,
  created_at timestamptz not null default now()
);

-- One-time code for setting a new password. Only its SHA-256 is stored.
alter table users add column if not exists recovery_hash text;

create table if not exists profiles (
  user_id text primary key references users(id) on delete cascade,
  diet text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  budget int check (budget > 0),
  city text not null,
  address_line text not null,
  lat double precision not null,
  lng double precision not null
);

-- Only the SHA-256 of a token is stored, so a leaked table grants no access.
create table if not exists tokens (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  token_hash text not null unique,
  kind text not null check (kind in ('session','mcp','eval')),
  label text not null default '',
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
-- An assistant with this kind of token cannot finish an order: the user approves it inside Twiggy.
alter table tokens add column if not exists ask_first boolean not null default false;
create index if not exists tokens_user on tokens(user_id);

create table if not exists restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text not null,             -- untrusted third-party text: never sent to a model
  lat double precision not null,
  lng double precision not null,
  rating double precision not null,
  open_hours text not null,
  is_open boolean not null,
  price_band int not null
);
create index if not exists restaurants_city on restaurants(city);

create table if not exists dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id) on delete cascade,
  name text not null,
  veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level int not null,
  allergens text[] not null default '{}',
  price int not null check (price > 0),
  prep_minutes int not null,
  rating double precision not null
);
create index if not exists dishes_restaurant on dishes(restaurant_id);

-- One open cart per user. The limit_* columns are what the user asked for this time;
-- they can only tighten the profile, never loosen it.
create table if not exists carts (
  user_id text primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  limit_allergens text[] not null default '{}',
  limit_diet text check (limit_diet in ('veg','jain','eggetarian','nonveg')),
  limit_total int check (limit_total > 0),
  share_code text unique,
  updated_at timestamptz not null default now()
);

create table if not exists cart_items (
  user_id text not null references carts(user_id) on delete cascade,
  dish_id text not null references dishes(id),
  quantity int not null check (quantity > 0),
  added_by text,                         -- friend's name on a group order, null for the owner
  added_at timestamptz not null default now(),
  primary key (user_id, dish_id)
);

create table if not exists confirmations (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  stage int not null check (stage in (1, 2)),   -- 2 = second yes, for orders above the high-value threshold
  cart_hash text not null,
  total int not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists confirmations_user on confirmations(user_id);

create table if not exists orders (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  confirmation_id text not null unique references confirmations(id),  -- one confirmation, at most one order
  status text not null check (status in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total int not null,
  eta_minutes int not null,
  deliver_to text not null,
  placed_at timestamptz not null default now(),
  status_at timestamptz not null default now()
);
create index if not exists orders_user on orders(user_id, placed_at desc);
create index if not exists orders_active on orders(status) where status not in ('DELIVERED','CANCELLED');

-- Orders an outside assistant wants to place, waiting for the user's own tap.
create table if not exists approvals (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  requested_id text not null unique,             -- the confirmation id the assistant used
  confirmation_id text not null,                 -- the one to place with; a second one above the high-value threshold
  assistant text not null,
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  order_id text references orders(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists approvals_user on approvals(user_id, status);

create table if not exists order_items (
  order_id text not null references orders(id) on delete cascade,
  dish_id text not null references dishes(id),
  name text not null,
  unit_price int not null,
  quantity int not null,
  primary key (order_id, dish_id)
);

create table if not exists order_events (
  order_id text not null references orders(id) on delete cascade,
  status text not null,
  at timestamptz not null default now(),
  primary key (order_id, status)
);

create table if not exists conversations (
  user_id text primary key references users(id) on delete cascade,
  turn int not null default 0,
  messages jsonb not null default '[]',      -- what the model sees
  transcript jsonb not null default '[]',    -- what the web app shows
  previews jsonb not null default '{}',      -- confirmation id -> turn it was shown in
  updated_at timestamptz not null default now()
);
