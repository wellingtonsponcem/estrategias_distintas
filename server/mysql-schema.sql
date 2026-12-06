-- Tabelas do Estratégias no MySQL da Hostinger (mesmo banco do ERP e do site).
-- Prefixo est_ para não colidir com as tabelas do ERP (que também tem "users").
-- Espelha o schema do Neon em server/init-db.js + server/update-schema.js.

CREATE TABLE IF NOT EXISTS est_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(50) DEFAULT 'client',
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS est_strategies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(255) NOT NULL UNIQUE,
  title VARCHAR(255) NOT NULL,
  client_name VARCHAR(255) NOT NULL,
  subtitle TEXT,
  description TEXT,
  meta_principal VARCHAR(255),
  territorio VARCHAR(255),
  prazo VARCHAR(255),
  approach VARCHAR(255),
  logo_url VARCHAR(500),
  cover_url VARCHAR(500),
  notion_url TEXT,
  drive_url TEXT,
  file_path VARCHAR(255) DEFAULT 'index.html',
  active BOOLEAN DEFAULT TRUE,
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS est_strategy_access (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT,
  strategy_id INT,
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_est_access (user_id, strategy_id),
  CONSTRAINT fk_est_access_user FOREIGN KEY (user_id) REFERENCES est_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_est_access_strategy FOREIGN KEY (strategy_id) REFERENCES est_strategies(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS est_password_resets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT,
  token VARCHAR(255) NOT NULL UNIQUE,
  expires_at DATETIME(3) NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_est_reset_user FOREIGN KEY (user_id) REFERENCES est_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS est_briefings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  client_name VARCHAR(255) NOT NULL,
  company_name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  whatsapp VARCHAR(100),
  niche VARCHAR(255),
  status VARCHAR(50) DEFAULT 'novo',
  data LONGTEXT NOT NULL,
  edit_token VARCHAR(64) UNIQUE,
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
