# Run NJUST_AI Evals

### Prerequisites

- [Docker Desktop](https://docs.docker.com/desktop/)
- [git](https://git-scm.com/)
- That's it!

### Setup

Clone the NJUST_AI repo:

```sh
git clone https://github.com/JunjieChen0/NJUST.git
cd NJUST
```

Add your OpenRouter API key:

```sh
echo "OPENROUTER_API_KEY=sk-or-v1-[...]" > packages/evals/.env.local
```

`pnpm evals` copies `packages/evals/.env.sample` to `.env.development` when that file is missing. Edit the copy before running: replace the `DATABASE_URL` placeholder and set `EVALS_ADMIN_SECRET` to a strong value. Production refuses to start without it.

### Run

Start the evals service:

```sh
pnpm evals
```

The initial build process can take a minute or two. Upon success you should see output indicating that a web service is running on localhost:3446:
<img width="1182" src="https://github.com/user-attachments/assets/34f25a59-1362-458c-aafa-25e13cdb2a7a" />

Additionally, you'll find in Docker Desktop that database and redis services are running:
<img width="1283" src="https://github.com/user-attachments/assets/ad75d791-9cc7-41e3-8168-df7b21b49da2" />

Navigate to [localhost:3446](http://localhost:3446/) in your browser and click the 🚀 button.

By default an evals run will run all programming exercises in [NJUST_AI Evals](https://github.com/RooCodeInc/Roo-Code-Evals) repository with default settings. You must choose a model; there is no default. You can also select any subset of the exercises you'd like. For advanced configuration you can import a NJUST_AI settings file which will allow you to run the evals with NJUST_AI configured any way you'd like (this includes custom modes, custom instructions, etc).

<img width="1053" src="https://github.com/user-attachments/assets/2367eef4-6ae9-4ac2-8ee4-80f981046486" />

After clicking "Launch" you should find that a "controller" container has spawned as well as `N` "task" containers where `N` is the value you chose for concurrency:
<img width="1283" src="https://github.com/user-attachments/assets/024413e2-c886-4272-ab59-909b4b114e7c" />

The web app's UI should update in realtime with the results of the eval run:
<img width="1053" src="https://github.com/user-attachments/assets/6fe3b651-0898-4f14-a231-3cc8d66f0e1f" />

## Resource Usage

If you want to run evals with high parallelism by increasing the concurrency you need to be mindful of your Docker resource limits.

We've found the following formula to be helpful in practice:

```
Memory Limit = 3GB * concurrency
CPU Limit = 2 * concurrency
```

The memory and CPU limits can be set from the "Resources" section of the Docker Desktop settings:

<img width="996" src="https://github.com/user-attachments/assets/a1cbb27d-b09c-450c-9fa8-b662c0537d48" />

## Stopping

To stop an evals run early you can simply stop the "controller" container using Docker Desktop. This will prevent any new task containers from being spawned. You can optionally stop any existing task containers immediately or let them finish their current tasks at which point they will exit.

<img width="1302" alt="Screenshot 2025-06-06 at 9 00 41 AM" src="https://github.com/user-attachments/assets/a9d4725b-730c-441a-ba24-ac99f9599ced" />

## Advanced Usage

The evals system runs VS Code headlessly in Docker containers for consistent, reproducible environments. While this design ensures reliability, it can make debugging more challenging. For debugging purposes, you can run the system locally on macOS, though this approach is less reliable due to hardware and environment variability.

To configure your macOS system to run evals locally, execute the setup script:

```sh
cd packages/evals && ./scripts/setup.sh
```

The setup script does the following:

- Installs development tools: Homebrew, mise, GitHub CLI, pnpm
- Installs programming languages: Node.js 20.19.2, Python 3.13.2, Go 1.24.2, Rust 1.85.1, Java 17
- Sets up VS Code with required extensions
- Configures Docker services (PostgreSQL, Redis)
- Clones/updates the evals repository
- Creates and migrates a Postgres database
- Prompts for an OpenRouter API key to add to `.env.local`
- Optionally builds and installs the NJUST_AI extension from source

## Port Configuration

`docker-compose.yml` binds these ports on `127.0.0.1` when no override is set:

- **PostgreSQL**: 5432 (external) → 5432 (internal), override with `EVALS_DB_PORT`
- **Redis**: 6379 (external) → 6379 (internal), override with `EVALS_REDIS_PORT`
- **Web Service**: 3446 (external) → 3446 (internal), override with `EVALS_WEB_PORT`

The `DATABASE_URL` in `.env.sample` points at port 5433, so set `EVALS_DB_PORT=5433` or change the URL to match.

### Customizing Ports

Add your preferred ports to `packages/evals/.env.local`:

```sh
# Avoids the standard PostgreSQL and Redis ports
EVALS_DB_PORT=5433
EVALS_REDIS_PORT=6380
EVALS_WEB_PORT=3446
```

The port in `DATABASE_URL` must match `EVALS_DB_PORT` when you connect from the host.

### Port Conflict Resolution

If you encounter port conflicts when running `pnpm evals`, you have several options:

1. **Customize ports** (recommended): Use the `.env.local` file to set different ports
2. **Stop conflicting services**: Temporarily stop other PostgreSQL/Redis services
3. **Use Docker networks**: Run services in isolated Docker networks

## Troubleshooting

Here are some errors that you might encounter along with potential fixes:

Problem:

```sh
Error response from daemon: network 3d812c43410fcad072c764fa872a53fc0a5edf33634964699242a886947aff1a not found
```

Solution:

Prune orphaned resources:

```sh
docker system prune -f
```
