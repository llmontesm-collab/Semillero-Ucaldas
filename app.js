
    // ============================================================
    // CONEXIÓN A SUPABASE + INICIO DE SESIÓN
    // Ver datos: cualquier persona. Guardar/editar: solo usuarios con sesión.
    // ============================================================
    const SUPABASE_URL = "https://rwvdvudbsbwpopbdfcto.supabase.co";
    const SUPABASE_ANON_KEY = "sb_publishable_DTF1qX-US3Njuq6B5smcdA_dP8PUMZd";
    const SUPABASE_TABLA = "stem_data";
    const CLAVE_SESION = "sb_sesion_stem";

    const store = {
      cache: {},
      remoto: false,
      timers: {},
      sesion: null,   // { access_token, refresh_token, expires_at, email }

      _cfg() { return !SUPABASE_URL.includes("TU-PROYECTO") && !SUPABASE_ANON_KEY.includes("TU_CLAVE"); },
      _h() {
        const h = { "apikey": SUPABASE_ANON_KEY, "Content-Type": "application/json" };
        if (this.sesion) h["Authorization"] = "Bearer " + this.sesion.access_token;
        else if (!SUPABASE_ANON_KEY.startsWith("sb_")) h["Authorization"] = "Bearer " + SUPABASE_ANON_KEY;
        return h;
      },
      puedeEditar() { return !!this.sesion; },

      // ---------- sesión ----------
      _guardarSesion(d) {
        this.sesion = {
          access_token: d.access_token,
          refresh_token: d.refresh_token,
          expires_at: Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
          email: (d.user && d.user.email) || (this.sesion && this.sesion.email) || ""
        };
        try { window.localStorage.setItem(CLAVE_SESION, JSON.stringify(this.sesion)); } catch (e) {}
      },
      _borrarSesion() {
        this.sesion = null;
        try { window.localStorage.removeItem(CLAVE_SESION); } catch (e) {}
      },
      async _refrescar() {
        if (!this.sesion) return false;
        try {
          const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
            method: "POST",
            headers: { "apikey": SUPABASE_ANON_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ refresh_token: this.sesion.refresh_token })
          });
          if (!r.ok) throw new Error(r.status);
          this._guardarSesion(await r.json());
          return true;
        } catch (e) { this._borrarSesion(); return false; }
      },
      async _tokenVigente() {
        if (this.sesion && this.sesion.expires_at - 60 < Date.now() / 1000) await this._refrescar();
      },
      async login(email, password) {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: { "apikey": SUPABASE_ANON_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ email: email, password: password })
        });
        if (!r.ok) throw new Error("credenciales");
        this._guardarSesion(await r.json());
        if (!(await this._esEditorServidor())) { this._borrarSesion(); throw new Error("no_editor"); }
      },
      logout() { this._borrarSesion(); this._limpiarLocal(); },
      // al cerrar sesión no deben quedar datos de estudiantes guardados en este navegador
      _limpiarLocal() {
        try { Object.keys(window.localStorage).filter(k => k.startsWith("stem_")).forEach(k => window.localStorage.removeItem(k)); } catch (e) {}
      },
      // Confirma en Supabase que el correo está en la tabla "editores" (función es_editor)
      async _esEditorServidor() {
        try {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/es_editor`, { method: "POST", headers: this._h(), body: "{}" });
          if (!r.ok) return false;
          return (await r.json()) === true;
        } catch (e) { return false; }
      },

      // ---------- datos ----------
      getItem(k) { return Object.prototype.hasOwnProperty.call(this.cache, k) ? this.cache[k] : null; },
      setItem(k, v) {
        if (!this.puedeEditar()) { this._aviso("🔒 Inicia sesión para guardar cambios."); return; }
        this.cache[k] = v;
        try { window.localStorage.setItem(k, v); } catch (e) {}   // respaldo local
        if (!this.remoto) return;
        clearTimeout(this.timers[k]);                              // agrupa cambios mientras se escribe
        this.pend.add(k);
        this.timers[k] = setTimeout(() => this._subir(k, v).finally(() => this.pend.delete(k)), 500);
      },
      removeItem(k) {
        if (!this.puedeEditar()) { this._aviso("🔒 Inicia sesión para guardar cambios."); return; }
        delete this.cache[k];
        try { window.localStorage.removeItem(k); } catch (e) {}
        if (!this.remoto) return;
        clearTimeout(this.timers[k]);
        this._tokenVigente().then(() =>
          fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLA}?key=eq.${encodeURIComponent(k)}`, { method: "DELETE", headers: this._h() }))
          .then(r => { if (!r.ok) throw new Error(r.status); })
          .catch(() => this._aviso("⚠️ No se pudo borrar en Supabase."));
      },
      versiones: {}, base: {}, pend: new Set(), fusionado: false,
      async _subir(k, v) {
        const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLA}`;
        const kq = encodeURIComponent(k);
        try {
          for (let intento = 0; intento < 4; intento++) {
            await this._tokenVigente();
            if (!this.sesion) throw new Error("sin sesión");
            const g = await fetch(`${url}?key=eq.${kq}&select=value,updated_at`, { headers: this._h() });
            if (!g.ok) throw new Error(g.status);
            const fila = (await g.json())[0];
            const ahora = new Date().toISOString();
            let r;
            if (!fila) {
              r = await fetch(url, { method: "POST", headers: { ...this._h(), "Prefer": "return=representation" }, body: JSON.stringify([{ key: k, value: JSON.parse(v), updated_at: ahora }]) });
              if (r.status === 409) continue;
            } else {
              if (this.versiones[k] !== fila.updated_at) {   // otro editor guardó antes: se combinan los cambios
                v = JSON.stringify(fusionar(JSON.parse(this.base[k] || "null"), JSON.parse(v), fila.value));
                this.cache[k] = v; this.versiones[k] = fila.updated_at; this.base[k] = JSON.stringify(fila.value);
                this.fusionado = true;
              }
              r = await fetch(`${url}?key=eq.${kq}&updated_at=eq.${encodeURIComponent(fila.updated_at)}`, { method: "PATCH", headers: { ...this._h(), "Prefer": "return=representation" }, body: JSON.stringify({ value: JSON.parse(v), updated_at: ahora }) });
            }
            if (r.status === 401 || r.status === 403) { this._borrarSesion(); this.actualizarUI(); this._aviso("🔒 Tu sesión expiró o no tienes permiso. Inicia sesión de nuevo."); return; }
            if (!r.ok) throw new Error(r.status + " " + (await r.text()));
            const filas = await r.json();
            if (!filas.length) continue;                     // alguien se adelantó: reintentar combinando
            this.versiones[k] = filas[0].updated_at; this.base[k] = v;
            if (this.fusionado) { this.fusionado = false; this._aviso("🔄 Se combinaron tus cambios con los de otro editor."); try { cargarEstado(); } catch (e) {} }
            return;
          }
          throw new Error("conflicto persistente");
        } catch (e) {
          console.error("Supabase:", e);
          this._aviso("⚠️ No se pudo guardar en Supabase. Revisa tu conexión.");
        }
      },
      async cargar() {
        try { const g = window.localStorage.getItem(CLAVE_SESION); if (g) this.sesion = JSON.parse(g); } catch (e) {}
        if (this.sesion) await this._tokenVigente();
        if (this.sesion && !(await this._esEditorServidor())) this._borrarSesion();

        // Visitante sin sesión: solo datos globales y anonimizados (función datos_publicos en Supabase)
        if (!this.sesion) {
          this.cache = {};
          if (!this._cfg()) return;
          try {
            const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/datos_publicos`, { method: "POST", headers: this._h(), body: "{}" });
            if (!r.ok) throw new Error(r.status + " " + (await r.text()));
            const d = await r.json();
            Object.keys(d || {}).forEach(k => { this.cache[k] = JSON.stringify(d[k]); });
            this.remoto = true;
          } catch (e) {
            console.error("Supabase:", e);
            this.remoto = false;
            this._aviso("⚠️ No se pudieron cargar los datos globales.");
          }
          return;
        }

        const local = {};
        try { for (let i = 0; i < window.localStorage.length; i++) { const k = window.localStorage.key(i); if (k.startsWith("stem_")) local[k] = window.localStorage.getItem(k); } } catch (e) {}
        this.cache = { ...local };
        if (!this._cfg()) { this._aviso("⚠️ Supabase sin configurar: los datos se guardan solo en este navegador."); return; }
        try {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLA}?select=key,value,updated_at`, { headers: this._h() });
          if (!r.ok) throw new Error(r.status + " " + (await r.text()));
          const filas = await r.json();
          const remotas = {};
          filas.forEach(f => { remotas[f.key] = JSON.stringify(f.value); this.versiones[f.key] = f.updated_at; this.base[f.key] = remotas[f.key]; });
          this.cache = { ...remotas };
          this.remoto = true;
          // migración: solo un editor con sesión sube lo que exista en este navegador y falte en Supabase
          if (this.sesion) {
            for (const k of Object.keys(local)) {
              if (!(k in remotas)) { this.cache[k] = local[k]; await this._subir(k, local[k]); }
            }
          }
        } catch (e) {
          console.error("Supabase:", e);
          this.remoto = false;
          this._aviso("⚠️ Sin conexión con Supabase: se muestran los datos locales.");
        }
      },
      _aviso(msg) { setTimeout(() => { try { mostrarToast(msg); } catch (e) { console.warn(msg); } }, 300); },

      // ---------- interfaz de sesión ----------
      actualizarUI() {
        const editor = this.puedeEditar();
        document.body.classList.toggle("solo-lectura", !editor);
        const b = document.getElementById("btnSesion");
        if (b) {
          b.textContent = editor ? "🚪 Cerrar sesión" : "🔐 Iniciar sesión";
          b.title = editor ? ("Sesión: " + this.sesion.email) : "Solo los editores autorizados pueden guardar cambios";
        }
        const badge = document.querySelector(".badge-sync");
        if (badge) badge.textContent = editor ? ("Editor: " + this.sesion.email) : "Modo solo lectura";
      }
    };

    function manejarSesion() {
      if (store.puedeEditar()) {
        store.logout();
        store.actualizarUI();
        mostrarToast("👋 Sesión cerrada. Ahora solo puedes ver los datos.");
        store.cargar().then(() => { cargarEstado(); store.actualizarUI(); });
      } else {
        document.getElementById("loginOverlay").style.display = "flex";
        document.getElementById("loginEmail").focus();
      }
    }
    function cerrarLogin() {
      document.getElementById("loginOverlay").style.display = "none";
      document.getElementById("loginError").textContent = "";
      document.getElementById("loginPass").value = "";
    }
    async function enviarLogin() {
      const email = document.getElementById("loginEmail").value.trim();
      const pass = document.getElementById("loginPass").value;
      const err = document.getElementById("loginError");
      err.textContent = "";
      if (!email || !pass) { err.textContent = "Escribe tu correo y tu contraseña."; return; }
      try {
        await store.login(email, pass);
        cerrarLogin();
        await store.cargar();
        cargarEstado();
        store.actualizarUI();
        mostrarToast("✅ Sesión iniciada. Ya puedes editar y guardar.");
      } catch (e) {
        err.textContent = (e && e.message === "no_editor") ? "Este correo no está autorizado como editor." : "Correo o contraseña incorrectos.";
      }
    }
  

    // ESTADO CENTRAL DE LA APLICACIÓN
    const DATOS_INICIALES = [
      { id: "EST001", nombre: "Acosta Gallego Sal", doc: "1056130", edad: 10, gen: "F", inst: "Santo Doming", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST002", nombre: "Alzate Serna Juan", doc: "1054882", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST003", nombre: "Arias Kevin Santiag", doc: "1055834", edad: 12, gen: "M", inst: "Santo Doming", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST004", nombre: "Ariza Buitrago Sam", doc: "1056141", edad: 8, gen: "M", inst: "Seráfico San A", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST005", nombre: "Avila Gómez Emilia", doc: "1056133", edad: 12, gen: "F", inst: "Home Schooli", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST006", nombre: "Avila Gómez Victor", doc: "1056133", edad: 6, gen: "F", inst: "Home Schooli", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST007", nombre: "Botero Campiño Ju", doc: "1054888", edad: 8, gen: "M", inst: "Los Ángeles", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST008", nombre: "Botero Cardona Lu", doc: "1056129", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST009", nombre: "Bravo Valencia Kev", doc: "1196714", edad: 12, gen: "M", inst: "Santo Doming", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST010", nombre: "Bueno González Ju", doc: "1056134", edad: 11, gen: "M", inst: "La Consolata", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST011", nombre: "Buitrago Arboleda S", doc: "1056129", edad: 13, gen: "M", inst: "Redentoristas", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST012", nombre: "Buritica Castro Sam", doc: "1056133", edad: 11, gen: "M", inst: "Colegio de Cr", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST013", nombre: "Cardona Montoya L", doc: "1127542", edad: 13, gen: "F", inst: "Home Schooli", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST014", nombre: "García Gutiérrez Ju", doc: "1056138", edad: 14, gen: "M", inst: "Universitario", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST015", nombre: "González Valencia", doc: "1055759", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST016", nombre: "Gutierrez Giraldo S", doc: "1054400", edad: 13, gen: "M", inst: "Instituto para l", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST017", nombre: "Henao Hernández M", doc: "1053129", edad: 13, gen: "M", inst: "La Consolata", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST018", nombre: "Hernández Gallego", doc: "1056129", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST019", nombre: "López Hincapié Mig", doc: "1056131", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST020", nombre: "Arcila Ramírez Mar", doc: "1056131", edad: 12, gen: "M", inst: "Ángeles - Villa", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST021", nombre: "Arcila Ramírez Juan", doc: "1056131", edad: 12, gen: "M", inst: "Ángeles - Villa", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST022", nombre: "Marulanda López E", doc: "1056138", edad: 8, gen: "M", inst: "Mariscal Sucre", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST023", nombre: "Mejía Garzón Valen", doc: "1056135", edad: 10, gen: "M", inst: "Redentoristas", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST024", nombre: "Molina Galvis Danie", doc: "11149574", edad: 11, gen: "M", inst: "Santo Doming", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST025", nombre: "Montaño Caicedo E", doc: "1056130", edad: 11, gen: "M", inst: "Santo Doming", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST026", nombre: "Montes Tapasco Sa", doc: "1055758", edad: 13, gen: "F", inst: "Instituto para l", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST027", nombre: "Morales Mazo Gabr", doc: "1054885", edad: 12, gen: "M", inst: "Redentoristas", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST028", nombre: "Muñoz Jiménez Fed", doc: "1054884", edad: 12, gen: "M", inst: "Malabar", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST029", nombre: "Obando Bustamant", doc: "1054879", edad: 13, gen: "M", inst: "Col Rosario", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST030", nombre: "Obando Castaño M", doc: "1056131", edad: 13, gen: "F", inst: "Col Rosario", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST031", nombre: "Ospina Escobar Da", doc: "1056138", edad: 8, gen: "M", inst: "Home Schooli", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST032", nombre: "Osorio González M", doc: "1054400", edad: 12, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST033", nombre: "Patiño Escobar Jua", doc: "1109562", edad: 10, gen: "M", inst: "Redentoristas", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST034", nombre: "Peña Peralta Samu", doc: "1055761", edad: 10, gen: "M", inst: "Ángeles - Villa", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST035", nombre: "Pérez Calderón Joa", doc: "1054882", edad: 13, gen: "M", inst: "Marco Fidel S", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST036", nombre: "Pineda Ibarguen Jo", doc: "1053842", edad: 14, gen: "M", inst: "Malabar", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST037", nombre: "Rodríguez García S", doc: "1055361", edad: 13, gen: "M", inst: "Instituto para l", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST038", nombre: "Salazar Zuluaga Jim", doc: "1056129", edad: 12, gen: "M", inst: "Santo Doming", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST039", nombre: "Salinas Yerik", doc: "1054884", edad: 13, gen: "M", inst: "Santo Doming", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST040", nombre: "Santafé Dylan", doc: "1054881", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST041", nombre: "Santander Parra Sa", doc: "1054881", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST042", nombre: "Valencia Duarte An", doc: "1056130", edad: 13, gen: "F", inst: "San Luis Gonz", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST043", nombre: "Vélez Orjuela María", doc: "1055575", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST044", nombre: "Vergara Correa Jua", doc: "1053340", edad: 14, gen: "M", inst: "Malabar", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST045", nombre: "Marín Vargas Pedro", doc: "1054874", edad: 15, gen: "M", inst: "La Consolata", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST046", nombre: "Villa Botero Sara", doc: "1054883", edad: 13, gen: "F", inst: "Col Rosario", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST047", nombre: "Bolaños Galvis ILan", doc: "1034308", edad: 10, gen: "F", inst: "Santa Luisa de", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST048", nombre: "Arcila Franco Mateo", doc: "1054872", edad: 17, gen: "M", inst: "Universidad de", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST049", nombre: "Cárdenas Rodrígue", doc: "1029284", edad: 15, gen: "M", inst: "Gerardo Arias", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST050", nombre: "Mejía Giraldo Juan", doc: "1107862", edad: 15, gen: "M", inst: "Gerardo Arias", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST051", nombre: "Aristizábal Echever", doc: "1054400", edad: 15, gen: "M", inst: "La Consolata", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST052", nombre: "Diaz Castro Ian Alej", doc: "1206223", edad: 8, gen: "M", inst: "Los Andes Ch", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST053", nombre: "Sánchez Villero Edr", doc: "1056140", edad: 8, gen: "M", inst: "Col Rosario", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST054", nombre: "Santa Avilán Emilio", doc: "1056133", edad: 10, gen: "M", inst: "Colegio de Cr", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST055", nombre: "Montes Hoyos Migu", doc: "1048753", edad: 15, gen: "M", inst: "La Consolata", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST056", nombre: "Bueno González Sa", doc: "1056143", edad: 8, gen: "F", inst: "La Consolata", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST057", nombre: "Cardona Gómez Ja", doc: "1053844", edad: 10, gen: "M", inst: "La Consolata", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST058", nombre: "López Ocampo Sam", doc: "1056134", edad: 10, gen: "M", inst: "La Consolata", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST059", nombre: "Albarrán Castellano", doc: "1235243", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST060", nombre: "Arboleda Herrera Ju", doc: "1054882", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST061", nombre: "Cañas Rincón Joaq", doc: "1056129", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST062", nombre: "Duque Ospina Isab", doc: "1056129", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST063", nombre: "Gallego Gaviria Isa", doc: "1054882", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST064", nombre: "López Montoya Mig", doc: "1056129", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST065", nombre: "Muñoz Alzate Thom", doc: "1054882", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST066", nombre: "Orozco Sequiavizza", doc: "1056129", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST067", nombre: "Ramos Muñoz Mar", doc: "1054882", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST068", nombre: "Santander Parra Sa", doc: "1054881", edad: 13, gen: "M", inst: "Normal de S M", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST069", nombre: "Valencia González", doc: "1055759", edad: 13, gen: "F", inst: "Normal de S M", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST070", nombre: "Agudelo Montoya J", doc: "1056128", edad: 13, gen: "M", inst: "Normal Super", nivel: "Desarrolladores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST071", nombre: "Bedoya Caicedo Sa", doc: "1054880", edad: 13, gen: "M", inst: "Instituto Latino", nivel: "Creadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST072", nombre: "Cardona Echeverry", doc: "1054879", edad: 13, gen: "F", inst: "Normal Super", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST073", nombre: "Bedoya Valeria", doc: "1054879", edad: 13, gen: "F", inst: "Normal Super", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST074", nombre: "Cortes Galvis Isabe", doc: "1056128", edad: 13, gen: "F", inst: "Normal Super", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST075", nombre: "Franco Ríos Luzian", doc: "1056128", edad: 13, gen: "F", inst: "Normal Super", nivel: "Ingenieros", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST076", nombre: "Gómez Salazar Ga", doc: "1055759", edad: 13, gen: "F", inst: "Normal Super", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST077", nombre: "González Navarro G", doc: "1055758", edad: 13, gen: "M", inst: "Normal Super", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST078", nombre: "Idárraga Lozano Mi", doc: "1054879", edad: 13, gen: "F", inst: "Normal Super", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST079", nombre: "Rendon Valencia M", doc: "1055759", edad: 13, gen: "M", inst: "Normal Super", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST080", nombre: "Restrepo Escobar L", doc: "1055759", edad: 13, gen: "F", inst: "Normal Super", nivel: "Innovadores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST081", nombre: "Zapata Bedoya Vale", doc: "1054880", edad: 13, gen: "F", inst: "Normal Super", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST082", nombre: "Castellanos Loaiza", doc: "", edad: 7, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST083", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST084", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST085", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST086", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST087", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST088", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST089", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST090", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 },
      { id: "EST091", nombre: "Nuevo Estudiante", doc: "", edad: 15, gen: "M", inst: "NN", nivel: "Exploradores", docente: "Carlos Ramirez", cohorte: "2026-1", est: "Activo", diag: 80, reto1: 80, parcial: 80, proy: 80, sust: 80, asis: 90 }
    ];

    const NIVELES = ["Exploradores", "Creadores", "Innovadores", "Desarrolladores", "Ingenieros"];
    const DOCENTES_INICIALES = ["Carlos Ramirez", "Ana Martinez", "Laura Restrepo"];
    const INSTITUCIONES_INICIALES = [...new Set(DATOS_INICIALES.map(e => e.inst).filter(Boolean))];
    let docentes = ["Carlos Ramirez", "Ana Martinez", "Laura Restrepo"];
    let instituciones = [...INSTITUCIONES_INICIALES];

    const COMPETENCIAS_INICIALES = [
      { cod: "CMP01", nombre: "Pensamiento Computacional", desc: "Descomposición, reconocimiento de patrones y algoritmos para resolución de problemas.", puntaje: 86, nivel: "Avanzado" },
      { cod: "CMP02", nombre: "Programación", desc: "Lógica estructurada, variables, condicionales y ciclos en entornos visuales y texto.", puntaje: 82, nivel: "Intermedio - Alto" },
      { cod: "CMP03", nombre: "Robótica", desc: "Diseño, ensamblaje, sensores, actuadores y control automatizado de hardware.", puntaje: 88, nivel: "Avanzado" },
      { cod: "CMP04", nombre: "Creatividad e Innovación", desc: "Generación de soluciones originales orientadas a necesidades territoriales.", puntaje: 91, nivel: "Sobresaliente" },
      { cod: "CMP05", nombre: "Comunicación Científica", desc: "Sustentación de proyectos, divulgación técnica y argumentación de resultados.", puntaje: 84, nivel: "Intermedio - Alto" },
      { cod: "CMP06", nombre: "Trabajo Colaborativo", desc: "Gestión en equipo multidisciplinario, roles y resolución conjunta de retos.", puntaje: 89, nivel: "Avanzado" }
    ];

    const PROYECTOS_INICIALES = [
      { id: "PRY01", nombre: "Brazo Robótico Clasificador", nivel: "Ingenieros", ods: "ODS 9 - Industria e Innovación", tutor: "Laura Restrepo", estado: "Completado" },
      { id: "PRY02", nombre: "Sistema de Riego IoT", nivel: "Desarrolladores", ods: "ODS 11 - Ciudades Sostenibles", tutor: "Carlos Ramirez", estado: "En Progreso" },
      { id: "PRY03", nombre: "Sensor de Calidad de Aire", nivel: "Innovadores", ods: "ODS 13 - Acción por el Clima", tutor: "Ana Martinez", estado: "Completado" },
      { id: "PRY04", nombre: "Plataforma Gamificada de Matemáticas", nivel: "Creadores", ods: "ODS 4 - Educación de Calidad", tutor: "Laura Restrepo", estado: "Completado" },
      { id: "PRY05", nombre: "Carro Seguidor de Línea", nivel: "Exploradores", ods: "ODS 9 - Industria e Innovación", tutor: "Carlos Ramirez", estado: "Completado" },
      { id: "PRY06", nombre: "Bio-reactor Automatizado", nivel: "Ingenieros", ods: "ODS 9 - Industria e Innovación", tutor: "Ana Martinez", estado: "En Progreso" },
      { id: "PRY07", nombre: "Semáforo Inteligente Solar", nivel: "Desarrolladores", ods: "ODS 11 - Ciudades Sostenibles", tutor: "Laura Restrepo", estado: "Completado" },
      { id: "PRY08", nombre: "Monitor de Energía Renovable", nivel: "Innovadores", ods: "ODS 13 - Acción por el Clima", tutor: "Carlos Ramirez", estado: "Completado" }
    ];

    const CERT_PLANTILLA_INICIAL = {
      institucion: "FUNDACIÓN EDUTECH SOCIAL • SEMILLERO DE ROBÓTICA - UNIVERSIDAD DE CALDAS",
      titulo: "CERTIFICADO DE EXCELENCIA Y APROBACIÓN STEM",
      subtitulo: "PROGRAMA DE INVESTIGACIÓN, DESARROLLO TECNOLÓGICO Y ROBÓTICA EDUCATIVA",
      intro: "Se otorga con distinción el presente reconocimiento a:",
      textoLogro: "acreditando competencias sobresalientes en pensamiento computacional, robótica y desarrollo tecnológico.",
      lugarFecha: "Dado y firmado en Manizales, Caldas, Colombia",
      tutorNom: "Coordinador STEM",
      tutorCargo: "Docente Formador de Robótica",
      autoridadNom: "Dirección Ejecutiva",
      autoridadCargo: "Fundación EduTech Social - Semillero UCALDAS"
    };

    let competencias = [];
    let proyectos = [];
    let certPlantilla = {};

    let estudiantes = [];
    let pestanaActiva = "tab-dashboard";

    function cargarEstado() {
      cargarSesiones();
      const guardado = store.getItem("stem_estudiantes_v3");
      if (guardado) {
        try { estudiantes = JSON.parse(guardado); }
        catch (e) { estudiantes = store.puedeEditar() ? JSON.parse(JSON.stringify(DATOS_INICIALES)) : []; }
      } else {
        // sin sesión de editor nunca se muestran los registros de ejemplo con nombres
        estudiantes = store.puedeEditar() ? JSON.parse(JSON.stringify(DATOS_INICIALES)) : [];
      }

      const instGuardadas = store.getItem("stem_instituciones_v3");
      if (instGuardadas) {
        try { instituciones = JSON.parse(instGuardadas); }
        catch (e) { instituciones = [...INSTITUCIONES_INICIALES]; }
      } else {
        instituciones = [...INSTITUCIONES_INICIALES];
      }

      // Cargar docentes guardados
      const docGuardados = store.getItem("stem_docentes_v2");
      if (docGuardados) {
        try { docentes = JSON.parse(docGuardados); }
        catch (e) { docentes = ["Carlos Ramirez", "Ana Martinez", "Laura Restrepo"]; }
      } else {
        docentes = ["Carlos Ramirez", "Ana Martinez", "Laura Restrepo"];
      }

      // Sincronizar docentes presentes en estudiantes
      estudiantes.forEach(e => {
        if (e.docente && !docentes.includes(e.docente)) {
          docentes.push(e.docente);
        }
      });

      // Cargar competencias guardadas
      const compGuardadas = store.getItem("stem_competencias_v2");
      if (compGuardadas) {
        try { competencias = JSON.parse(compGuardadas); }
        catch (e) { competencias = JSON.parse(JSON.stringify(COMPETENCIAS_INICIALES)); }
      } else {
        competencias = JSON.parse(JSON.stringify(COMPETENCIAS_INICIALES));
      }

      // Cargar proyectos guardados
      const proyGuardados = store.getItem("stem_proyectos_v2");
      if (proyGuardados) {
        try { proyectos = JSON.parse(proyGuardados); }
        catch (e) { proyectos = JSON.parse(JSON.stringify(PROYECTOS_INICIALES)); }
      } else {
        proyectos = JSON.parse(JSON.stringify(PROYECTOS_INICIALES));
      }

      // Cargar plantilla de certificados
      const certGuardado = store.getItem("stem_cert_plantilla_v2");
      if (certGuardado) {
        try { certPlantilla = JSON.parse(certGuardado); }
        catch (e) { certPlantilla = JSON.parse(JSON.stringify(CERT_PLANTILLA_INICIAL)); }
      } else {
        certPlantilla = JSON.parse(JSON.stringify(CERT_PLANTILLA_INICIAL));
      }

      // Sincronizar instituciones presentes en estudiantes
      estudiantes.forEach(e => {
        if (e.inst && !instituciones.includes(e.inst)) {
          instituciones.push(e.inst);
        }
      });

      actualizarTodasLasPaginas();
    }

    function guardarCambios() {
      store.setItem("stem_estudiantes_v3", JSON.stringify(estudiantes));
      store.setItem("stem_instituciones_v3", JSON.stringify(instituciones));
      store.setItem("stem_docentes_v2", JSON.stringify(docentes));
      store.setItem("stem_competencias_v2", JSON.stringify(competencias));
      store.setItem("stem_proyectos_v2", JSON.stringify(proyectos));
      store.setItem("stem_cert_plantilla_v2", JSON.stringify(certPlantilla));
      store.setItem("stem_sesiones_v1", JSON.stringify(sesiones));
      mostrarToast("💾 Todos los datos y plantillas se han guardado con éxito.");
      actualizarTodasLasPaginas();
    }

    function restablecerDatos() {
      if (!store.puedeEditar()) { mostrarToast("🔒 Inicia sesión para restablecer."); return; }
      if (prompt("⚠️ Esto borra TODOS los datos para todos los usuarios y vuelve a los valores de ejemplo.\nSe descargará un respaldo antes.\n\nEscribe RESTABLECER para continuar:") === "RESTABLECER") {
        descargarRespaldo(true);
        store.removeItem("stem_estudiantes_v3");
        store.removeItem("stem_instituciones_v3");
        store.removeItem("stem_competencias_v2");
        store.removeItem("stem_proyectos_v2");
        store.removeItem("stem_cert_plantilla_v2");
        store.removeItem("stem_docentes_v2");
        store.removeItem("stem_sesiones_v1"); sesiones = [];
        docentes = ["Carlos Ramirez", "Ana Martinez", "Laura Restrepo"];
        instituciones = [...INSTITUCIONES_INICIALES];
        estudiantes = JSON.parse(JSON.stringify(DATOS_INICIALES));
        competencias = JSON.parse(JSON.stringify(COMPETENCIAS_INICIALES));
        proyectos = JSON.parse(JSON.stringify(PROYECTOS_INICIALES));
        certPlantilla = JSON.parse(JSON.stringify(CERT_PLANTILLA_INICIAL));
        actualizarTodasLasPaginas();
        mostrarToast("🔄 Todos los módulos se han restablecido a sus valores iniciales.");
      }
    }

    // FÓRMULA DE PROMEDIO PONDERADO STEM
    function calcProm(e) {
      const p = (Number(e.diag) * 0.1) +
                (Number(e.reto1) * 0.15) +
                (Number(e.parcial) * 0.20) +
                (Number(e.proy) * 0.35) +
                (Number(e.sust) * 0.20);
      return Math.round(p * 10) / 10;
    }

    function calcEstado(p) { return p >= 70 ? "OK" : "ALERTA"; }
    function calcAsisEstado(a) { return Number(a) >= 80 ? "NORMAL" : "CRITICA"; }

    // GESTIÓN DE EDICIÓN EN VIVO
    function actualizarCampo(idx, campo, valor) {
      if (campo === "diag" || campo === "reto1" || campo === "parcial" || campo === "proy" || campo === "sust" || campo === "asis" || campo === "edad") {
        let num = parseFloat(valor);
        if (isNaN(num)) num = 0;
        if (num < 0) num = 0;
        if (campo !== "edad" && num > 100) num = 100;
        estudiantes[idx][campo] = num;
      } else {
        estudiantes[idx][campo] = valor;
      }

      // Guardar automáticamente en memoria y refrescar todas las dependencias
      store.setItem("stem_estudiantes_v3", JSON.stringify(estudiantes));
      actualizarTodasLasPaginas();
    }

    function agregarEstudiante() {
      const maxNum = estudiantes.reduce((m, e) => Math.max(m, parseInt(String(e.id).replace(/\D/g, ""), 10) || 0), 0);
      const nuevoId = "EST" + String(maxNum + 1).padStart(3, '0');
      estudiantes.push({
        id: nuevoId,
        nombre: "Nuevo Estudiante",
        doc: "10538" + String(Math.floor(10000 + Math.random() * 90000)),
        edad: 15,
        gen: "M",
        inst: "NN",
        nivel: "Exploradores",
        docente: "Carlos Ramirez",
        cohorte: "2026-1",
        est: "Activo",
        diag: 80,
        reto1: 80,
        parcial: 80,
        proy: 80,
        sust: 80,
        asis: 90
      });
      guardarCambios();
      mostrarToast("➕ Estudiante agregado. Ya puedes editar sus datos.");
    }

    function eliminarEstudiante(idx) {
      if (confirm(`¿Eliminar a ${estudiantes[idx].nombre}?`)) {
        borrarFoto(estudiantes[idx].fotoPath);
        estudiantes.splice(idx, 1);
        guardarCambios();
        mostrarToast("🗑️ Estudiante eliminado.");
      }
    }

    // GESTIÓN DE DOCENTES TUTORES DINÁMICOS
    function agregarNuevoDocente() {
      const nombre = prompt("Ingrese el nombre completo del nuevo Docente Tutor:");
      if (!nombre || !nombre.trim()) return;
      const nombreLimpio = nombre.trim();
      if (!docentes.includes(nombreLimpio)) {
        docentes.push(nombreLimpio);
        store.setItem("stem_docentes_v2", JSON.stringify(docentes));
        mostrarToast(`👨‍🏫 Docente "${nombreLimpio}" agregado exitosamente.`);
        actualizarTodasLasPaginas();
      } else {
        mostrarToast(`ℹ️ El docente "${nombreLimpio}" ya existe.`);
      }
    }

    function cambiarDocenteEstudiante(idx, valor) {
      if (!valor) return;
      const valLimpio = valor.trim();
      if (valLimpio && !docentes.includes(valLimpio)) {
        docentes.push(valLimpio);
        store.setItem("stem_docentes_v2", JSON.stringify(docentes));
      }
      actualizarCampo(idx, 'docente', valLimpio);
    }

    function renderDatalistDocentes() {
      const dl = document.getElementById("dlDocentes");
      if (!dl) return;
      dl.innerHTML = docentes.map(d => `<option value="${d}"></option>`).join("");
    }

    function actualizarSlicerDocentes() {
      const slicer = document.getElementById("slicerDoc");
      if (!slicer) return;
      const valorActual = slicer.value;
      let html = '<option value="TODOS">Todos los Docentes</option>';
      docentes.forEach(d => {
        html += `<option value="${d}" ${valorActual === d ? 'selected' : ''}>${d}</option>`;
      });
      slicer.innerHTML = html;
    }

    function abrirGestionDocentes() {
      const modal = document.getElementById("modalDocentes");
      if (!modal) return;
      renderListaDocentesModal();
      modal.style.display = "block";
    }

    function cerrarGestionDocentes() {
      const modal = document.getElementById("modalDocentes");
      if (modal) modal.style.display = "none";
    }

    function renderListaDocentesModal() {
      const cont = document.getElementById("listaDocentesModal");
      if (!cont) return;
      let html = "";
      docentes.forEach((d, idx) => {
        const asignados = estudiantes.filter(e => e.docente === d).length;
        html += `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; margin-bottom: 6px; background: #ffffff; border-radius: 6px; border: 1px solid #e2e8f0;">
            <div>
              <strong style="color: #1e293b; font-size: 13px;">${d}</strong>
              <span style="font-size: 11px; color: #64748b; margin-left: 8px;">(${asignados} estudiantes asignados)</span>
            </div>
            <div>
              <button class="btn-act" style="background:#fee2e2;color:#dc2626;padding:3px 8px;font-size:11px;" onclick="eliminarDocenteModal(${idx})">🗑️ Eliminar</button>
            </div>
          </div>
        `;
      });
      cont.innerHTML = html;
    }

    function agregarDocenteDesdeModal() {
      const input = document.getElementById("inputNuevoDocenteModal");
      if (!input || !input.value.trim()) return;
      const nombre = input.value.trim();
      if (!docentes.includes(nombre)) {
        docentes.push(nombre);
        store.setItem("stem_docentes_v2", JSON.stringify(docentes));
        input.value = "";
        renderListaDocentesModal();
        actualizarTodasLasPaginas();
        mostrarToast(`👨‍🏫 Docente "${nombre}" registrado con éxito.`);
      } else {
        mostrarToast(`ℹ️ El docente "${nombre}" ya está registrado.`);
      }
    }

    function eliminarDocenteModal(idx) {
      const nombre = docentes[idx];
      const asignados = estudiantes.filter(e => e.docente === nombre).length;
      let msg = `¿Estás seguro de eliminar al docente "${nombre}"?`;
      if (asignados > 0) {
        msg += `\nActualmente tiene ${asignados} estudiante(s) asignado(s). Sus asignaciones se marcarán como "Por Asignar".`;
      }
      if (confirm(msg)) {
        docentes.splice(idx, 1);
        estudiantes.forEach(e => {
          if (e.docente === nombre) {
            e.docente = docentes.length > 0 ? docentes[0] : "Por Asignar";
          }
        });
        store.setItem("stem_docentes_v2", JSON.stringify(docentes));
        store.setItem("stem_estudiantes_v3", JSON.stringify(estudiantes));
        renderListaDocentesModal();
        actualizarTodasLasPaginas();
        mostrarToast(`🗑️ Docente "${nombre}" eliminado.`);
      }
    }

    // GESTIÓN DE INSTITUCIONES DINÁMICAS
    function agregarNuevaInstitucion() {
      const nombre = prompt("Ingrese el nombre de la nueva Institución Educativa:");
      if (!nombre || !nombre.trim()) return;
      const nombreLimpio = nombre.trim();
      if (!instituciones.includes(nombreLimpio)) {
        instituciones.push(nombreLimpio);
        store.setItem("stem_instituciones_v3", JSON.stringify(instituciones));
        mostrarToast(`🏛️ Institución "${nombreLimpio}" agregada exitosamente.`);
        actualizarTodasLasPaginas();
      } else {
        mostrarToast(`ℹ️ La institución "${nombreLimpio}" ya existe.`);
      }
    }

    function cambiarInstitucionEstudiante(idx, valor) {
      if (!valor) return;
      const valLimpio = valor.trim();
      if (valLimpio && !instituciones.includes(valLimpio)) {
        instituciones.push(valLimpio);
        store.setItem("stem_instituciones_v3", JSON.stringify(instituciones));
      }
      actualizarCampo(idx, 'inst', valLimpio);
    }

    function renderDatalistInstituciones() {
      const dl = document.getElementById("dlInstituciones");
      if (!dl) return;
      dl.innerHTML = instituciones.map(i => `<option value="${i}"></option>`).join("");
    }

    function actualizarSlicerInstituciones() {
      const slicer = document.getElementById("slicerInst");
      if (!slicer) return;
      const valorActual = slicer.value;
      let html = '<option value="TODOS">Todas las Instituciones</option>';
      instituciones.forEach(i => {
        html += `<option value="${i}" ${valorActual === i ? 'selected' : ''}>${i}</option>`;
      });
      slicer.innerHTML = html;
    }

    // ACTUALIZACIÓN DE TODAS LAS PÁGINAS
    // Ordena los estudiantes por número de ID y los renumera de forma consecutiva:
    // EST001, EST002, EST003... También actualiza los IDs guardados en la asistencia (ausentes).
    function ordenarEstudiantesPorId() {
      const num = e => {
        const m = String(e.id || "").match(/(\d+)/);
        return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
      };
      estudiantes = estudiantes
        .map((e, i) => ({ e, i }))
        .sort((a, b) => (num(a.e) - num(b.e)) || (a.i - b.i))
        .map(x => x.e);

      const mapa = {};            // ID antiguo -> ID nuevo
      let cambio = false;
      estudiantes.forEach((e, i) => {
        const nuevo = "EST" + String(i + 1).padStart(3, "0");
        if (e.id !== nuevo) {
          if (!(e.id in mapa)) mapa[e.id] = nuevo;
          e.id = nuevo;
          cambio = true;
        }
      });
      if (!cambio) return;

      // Asistencia: reasignar IDs; se descartan ausencias de estudiantes que ya no existen
      const vigentes = new Set(estudiantes.map(e => e.id));
      if (typeof sesiones !== "undefined" && Array.isArray(sesiones)) {
        sesiones.forEach(ses => {
          if (!Array.isArray(ses.ausentes)) return;
          ses.ausentes = [...new Set(ses.ausentes.map(id => (id in mapa ? mapa[id] : id)))]
            .filter(id => vigentes.has(id));
        });
      }

      // Guardar (en Supabase) solo si hay una sesión de editor iniciada
      if (store.puedeEditar()) {
        store.setItem("stem_estudiantes_v3", JSON.stringify(estudiantes));
        store.setItem("stem_sesiones_v1", JSON.stringify(sesiones));
      }
    }

    function actualizarTodasLasPaginas() {
      ordenarEstudiantesPorId();
      renderDatalistInstituciones();
      actualizarSlicerInstituciones();
      renderDatalistDocentes();
      actualizarSlicerDocentes();
      renderDashboard();
      renderTablaConsolidada();
      renderTablaEstudiantes();
      renderTablaEvaluaciones();
      renderTablaCompetencias();
      renderTablaProyectos();
      renderTablasDinamicas();
      actualizarComboCertificados();
    }

    // 1. DASHBOARD
    function renderDashboard() {
      const nivelFiltro = document.getElementById("slicerNivel") ? document.getElementById("slicerNivel").value : "TODOS";
      const instFiltro = document.getElementById("slicerInst") ? document.getElementById("slicerInst").value : "TODOS";
      const docFiltro = document.getElementById("slicerDoc") ? document.getElementById("slicerDoc").value : "TODOS";

      const filtrados = estudiantes.filter(e => {
        if (nivelFiltro !== "TODOS" && e.nivel !== nivelFiltro) return false;
        if (instFiltro !== "TODOS" && e.inst !== instFiltro) return false;
        if (docFiltro !== "TODOS" && e.docente !== docFiltro) return false;
        return true;
      });

      const total = filtrados.length;
      let sumProm = 0, sumAsis = 0, aprobados = 0, alertas = 0;

      filtrados.forEach(e => {
        const p = calcProm(e);
        sumProm += p;
        sumAsis += Number(e.asis);
        if (p >= 70) aprobados++; else alertas++;
      });

      document.getElementById("dashKpiTotal").textContent = total;
      document.getElementById("dashKpiAprob").textContent = total > 0 ? ((aprobados / total) * 100).toFixed(1) + "%" : "0.0%";
      document.getElementById("dashKpiRiesgo").textContent = alertas;
      document.getElementById("dashKpiAsis").textContent = total > 0 ? (sumAsis / total).toFixed(1) + "%" : "0.0%";
      document.getElementById("dashKpiProy").textContent = proyectos.length;

      // Gráfico 1: Rendimiento por Nivel
      const nivelData = {};
      NIVELES.forEach(n => nivelData[n] = { sum: 0, count: 0 });
      filtrados.forEach(e => {
        if (!nivelData[e.nivel]) nivelData[e.nivel] = { sum: 0, count: 0 };
        nivelData[e.nivel].sum += calcProm(e);
        nivelData[e.nivel].count++;
      });

      const coloresNivel = {
        "Exploradores": "#3b82f6",
        "Creadores": "#06b6d4",
        "Innovadores": "#10b981",
        "Desarrolladores": "#f59e0b",
        "Ingenieros": "#8b5cf6"
      };

      let htmlG1 = "";
      NIVELES.forEach(n => {
        const d = nivelData[n];
        const prom = d.count > 0 ? (d.sum / d.count).toFixed(1) : 0;
        const color = coloresNivel[n];
        htmlG1 += `
          <div class="bar-row">
            <span class="bar-label">${n}</span>
            <div class="bar-track">
              <div class="bar-fill" style="width: ${prom}%; background: ${color};">${prom}</div>
            </div>
            <span class="bar-val">${prom}</span>
          </div>`;
      });
      document.getElementById("chartRendNivel").innerHTML = htmlG1;

      // Gráfico 2: Distribución por Nivel
      let htmlG2 = "";
      NIVELES.forEach(n => {
        const count = nivelData[n].count;
        const porc = total > 0 ? Math.round((count / total) * 100) : 0;
        const color = coloresNivel[n];
        htmlG2 += `
          <div class="bar-row">
            <span class="bar-label">${n}</span>
            <div class="bar-track">
              <div class="bar-fill" style="width: ${porc}%; background: ${color};">${count} (${porc}%)</div>
            </div>
            <span class="bar-val">${count}</span>
          </div>`;
      });
      document.getElementById("chartDistNivel").innerHTML = htmlG2;

      // Gráfico 3: Rendimiento por Docente
      const docData = {};
      docentes.forEach(d => docData[d] = { sum: 0, count: 0 });
      filtrados.forEach(e => {
        if (!docData[e.docente]) docData[e.docente] = { sum: 0, count: 0 };
        docData[e.docente].sum += calcProm(e);
        docData[e.docente].count++;
      });

      let htmlG3 = "";
      docentes.forEach(d => {
        const dat = docData[d];
        if (!dat) return;
        const prom = dat.count > 0 ? (dat.sum / dat.count).toFixed(1) : 0;
        htmlG3 += `
          <div class="bar-row">
            <span class="bar-label">${d} <span style="font-size:10px; color:#64748b;">(${dat.count} est.)</span></span>
            <div class="bar-track">
              <div class="bar-fill" style="width: ${prom}%; background: #6366f1;">${prom}</div>
            </div>
            <span class="bar-val">${prom}</span>
          </div>`;
      });
      document.getElementById("chartRendDoc").innerHTML = htmlG3;

      // Gráfico 4: Comparativo Institución
      const instData = {};
      instituciones.forEach(i => instData[i] = { sumProm: 0, sumAsis: 0, count: 0 });
      filtrados.forEach(e => {
        if (!instData[e.inst]) instData[e.inst] = { sumProm: 0, sumAsis: 0, count: 0 };
        instData[e.inst].sumProm += calcProm(e);
        instData[e.inst].sumAsis += Number(e.asis);
        instData[e.inst].count++;
      });

      let htmlG4 = "";
      instituciones.forEach(i => {
        const idat = instData[i];
        if (!idat) return;
        const prom = idat.count > 0 ? (idat.sumProm / idat.count).toFixed(1) : 0;
        const asis = idat.count > 0 ? (idat.sumAsis / idat.count).toFixed(1) : 0;
        htmlG4 += `
          <div style="margin-bottom: 12px;">
            <div style="font-weight: 700; font-size: 12px; margin-bottom: 4px; color: #1e293b;">${i} <span style="font-size:11px; font-weight:normal; color:#64748b;">(${idat.count} est.)</span></div>
            <div class="bar-row" style="margin-bottom: 4px;">
              <span class="bar-label" style="width: 80px; font-size: 11px;">Promedio:</span>
              <div class="bar-track"><div class="bar-fill" style="width: ${prom}%; background: #2563eb;">${prom}</div></div>
              <span class="bar-val">${prom}</span>
            </div>
            <div class="bar-row">
              <span class="bar-label" style="width: 80px; font-size: 11px;">Asistencia:</span>
              <div class="bar-track"><div class="bar-fill" style="width: ${asis}%; background: #059669;">${asis}%</div></div>
              <span class="bar-val">${asis}%</span>
            </div>
          </div>`;
      });
      document.getElementById("chartCompInst").innerHTML = htmlG4;

      // Gráfico 5: Asistencia por Nivel
      const asisNivel = {};
      NIVELES.forEach(n => asisNivel[n] = { sum: 0, count: 0 });
      filtrados.forEach(e => {
        if (!asisNivel[e.nivel]) asisNivel[e.nivel] = { sum: 0, count: 0 };
        asisNivel[e.nivel].sum += Number(e.asis);
        asisNivel[e.nivel].count++;
      });

      let htmlG5 = "";
      NIVELES.forEach(n => {
        const dat = asisNivel[n];
        const asis = dat.count > 0 ? (dat.sum / dat.count).toFixed(1) : 0;
        const semColor = asis >= 90 ? "#059669" : (asis >= 80 ? "#d97706" : "#dc2626");
        htmlG5 += `
          <div class="bar-row">
            <span class="bar-label">${n}</span>
            <div class="bar-track"><div class="bar-fill" style="width: ${asis}%; background: ${semColor};">${asis}%</div></div>
            <span class="bar-val" style="color: ${semColor};">${asis}%</span>
          </div>`;
      });
      document.getElementById("chartAsisNivel").innerHTML = htmlG5;

      // Gráfico 6: Competencias STEM
      let htmlG6 = "";
      competencias.forEach(c => {
        htmlG6 += `
          <div class="bar-row">
            <span class="bar-label">${c.nombre}</span>
            <div class="bar-track"><div class="bar-fill" style="width: ${c.puntaje}%; background: #0891b2;">${c.puntaje}</div></div>
            <span class="bar-val">${c.puntaje}</span>
          </div>`;
      });
      document.getElementById("chartCompetencias").innerHTML = htmlG6;

      // Gráfico 7: Alertas Académicas
      const pOk = total > 0 ? Math.round((aprobados / total) * 100) : 0;
      const pAl = total > 0 ? Math.round((alertas / total) * 100) : 0;
      document.getElementById("chartAlertas").innerHTML = `
        <div class="bar-row">
          <span class="bar-label">Aprobados (OK &ge; 70)</span>
          <div class="bar-track"><div class="bar-fill" style="width: ${pOk}%; background: #059669;">${aprobados} (${pOk}%)</div></div>
          <span class="bar-val">${aprobados}</span>
        </div>
        <div class="bar-row">
          <span class="bar-label">Riesgo (ALERTA &lt; 70)</span>
          <div class="bar-track"><div class="bar-fill" style="width: ${pAl}%; background: #dc2626;">${alertas} (${pAl}%)</div></div>
          <span class="bar-val">${alertas}</span>
        </div>`;

      // Gráfico 8: Proyectos ODS
      const odsCount = {};
      proyectos.forEach(p => {
        const nomOds = p.ods.split(" - ")[0];
        odsCount[nomOds] = (odsCount[nomOds] || 0) + 1;
      });
      let htmlG8 = "";
      Object.keys(odsCount).forEach(k => {
        const cant = odsCount[k];
        const barWidth = Math.min(cant * 25, 100);
        htmlG8 += `
          <div class="bar-row">
            <span class="bar-label">${k}</span>
            <div class="bar-track"><div class="bar-fill" style="width: ${barWidth}%; background: #8b5cf6;">${cant} Proy</div></div>
            <span class="bar-val">${cant}</span>
          </div>`;
      });
      document.getElementById("chartProyODS").innerHTML = htmlG8;
    }

    function aplicarFiltrosDashboard() {
      renderDashboard();
    }

    // 2. BASE CONSOLIDADA
    function renderTablaConsolidada() {
      const tbody = document.getElementById("tbodyConsolidada");
      if (!tbody) return;
      const query = (document.getElementById("filtroConsolidada") ? document.getElementById("filtroConsolidada").value : "").toLowerCase();

      tbody.innerHTML = "";
      estudiantes.forEach(e => {
        if (query && !e.nombre.toLowerCase().includes(query) && !e.id.toLowerCase().includes(query)) return;
        const prom = calcProm(e);
        const estAcad = calcEstado(prom);
        const estAsis = calcAsisEstado(e.asis);

        let gClass = prom >= 80 ? "grade-high" : (prom >= 70 ? "grade-mid" : "grade-low");

        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><strong>${e.id}</strong></td>
          <td>${e.nombre}</td>
          <td>${docVista(e.doc)}</td>
          <td>${e.edad}</td>
          <td>${e.gen}</td>
          <td>${e.inst}</td>
          <td><span class="badge-status-pill" style="background:#eff6ff;color:#1e40af;">${e.nivel}</span></td>
          <td>${e.docente}</td>
          <td style="text-align: center;"><span class="grade-badge ${gClass}">${prom.toFixed(1)}</span></td>
          <td style="text-align: center; font-weight: 600;">${e.asis}%</td>
          <td style="text-align: center;"><span class="badge-status-pill ${estAcad === 'OK' ? 'badge-ok' : 'badge-alerta'}">${estAcad}</span></td>
          <td style="text-align: center;"><span class="badge-status-pill ${estAsis === 'NORMAL' ? 'badge-normal' : 'badge-critica'}">${estAsis}</span></td>
        `;
        tbody.appendChild(tr);
      });
    }

    // 3. ESTUDIANTES (EDITABLE)
    function renderTablaEstudiantes() {
      const tbody = document.getElementById("tbodyEstudiantes");
      if (!tbody) return;
      tbody.innerHTML = "";

      estudiantes.forEach((e, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><strong>${e.id}</strong></td>
          <td><div style="display:flex;align-items:center;gap:6px;">${fotoHtml(e, idx)}<input type="text" class="input-edit" style="min-width:175px;" value="${e.nombre}" onchange="actualizarCampo(${idx}, 'nombre', this.value)"></div></td>
          <td><input type="text" class="input-edit" style="min-width:105px;" value="${docVista(e.doc)}" onchange="actualizarCampo(${idx}, 'doc', this.value)"></td>
          <td><input type="number" class="input-edit input-num" value="${e.edad}" onchange="actualizarCampo(${idx}, 'edad', this.value)"></td>
          <td>
            <select class="select-edit" onchange="actualizarCampo(${idx}, 'gen', this.value)">
              <option value="M" ${e.gen === 'M' ? 'selected' : ''}>M</option>
              <option value="F" ${e.gen === 'F' ? 'selected' : ''}>F</option>
            </select>
          </td>
          <td>
            <input type="text" list="dlInstituciones" class="input-edit" style="min-width:150px;" value="${e.inst}" placeholder="Escribe o selecciona..." onchange="cambiarInstitucionEstudiante(${idx}, this.value)">
          </td>
          <td>
            <select class="select-edit" onchange="actualizarCampo(${idx}, 'nivel', this.value)">
              ${NIVELES.map(n => `<option value="${n}" ${e.nivel === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </td>
          <td>
            <input type="text" list="dlDocentes" class="input-edit" style="min-width:135px;" value="${e.docente}" placeholder="Escribe o selecciona docente..." onchange="cambiarDocenteEstudiante(${idx}, this.value)">
          </td>
          <td>
            <select class="select-edit" onchange="actualizarCampo(${idx}, 'est', this.value)">
              <option value="Activo" ${e.est === 'Activo' ? 'selected' : ''}>Activo</option>
              <option value="Inactivo" ${e.est === 'Inactivo' ? 'selected' : ''}>Inactivo</option>
            </select>
          </td>
          <td style="text-align: center;"><button class="btn-act" style="background:#fee2e2;color:#dc2626;padding:4px 8px;" onclick="eliminarEstudiante(${idx})">🗑️</button></td>
        `;
        tbody.appendChild(tr);
      });
    }

    // 4. EVALUACIONES (EDITABLE)
    function renderTablaEvaluaciones() {
      const tbody = document.getElementById("tbodyEvaluaciones");
      if (!tbody) return;
      tbody.innerHTML = "";

      estudiantes.forEach((e, idx) => {
        const prom = calcProm(e);
        const est = calcEstado(prom);
        let gClass = prom >= 80 ? "grade-high" : (prom >= 70 ? "grade-mid" : "grade-low");

        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><strong>${e.id}</strong></td>
          <td><strong>${e.nombre}</strong><br><span style="font-size: 11px; color: #64748b;">${e.nivel} &bull; ${e.inst}</span></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.diag}" oninput="actualizarCampo(${idx}, 'diag', this.value)"></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.reto1}" oninput="actualizarCampo(${idx}, 'reto1', this.value)"></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.parcial}" oninput="actualizarCampo(${idx}, 'parcial', this.value)"></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.proy}" oninput="actualizarCampo(${idx}, 'proy', this.value)"></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.sust}" oninput="actualizarCampo(${idx}, 'sust', this.value)"></td>
          <td style="text-align: center;"><input type="number" min="0" max="100" class="input-edit input-num" value="${e.asis}" oninput="actualizarCampo(${idx}, 'asis', this.value)"></td>
          <td style="text-align: center;"><span class="grade-badge ${gClass}">${prom.toFixed(1)}</span></td>
          <td style="text-align: center;"><span class="badge-status-pill ${est === 'OK' ? 'badge-ok' : 'badge-alerta'}">${est}</span></td>
        `;
        tbody.appendChild(tr);
      });
    }

    // 5. COMPETENCIAS STEM (EDITABLE EN VIVO)
    function renderTablaCompetencias() {
      const tbody = document.getElementById("tbodyCompetencias");
      if (!tbody) return;
      tbody.innerHTML = "";
      competencias.forEach((c, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><input type="text" class="input-edit" style="width: 80px; font-weight: 700;" value="${c.cod}" onchange="actualizarCompetencia(${idx}, 'cod', this.value)"></td>
          <td><input type="text" class="input-edit" style="font-weight: 700;" value="${c.nombre}" onchange="actualizarCompetencia(${idx}, 'nombre', this.value)"></td>
          <td><input type="text" class="input-edit" value="${c.desc}" onchange="actualizarCompetencia(${idx}, 'desc', this.value)"></td>
          <td style="text-align: center;">
            <input type="number" min="0" max="100" class="input-edit input-num" style="width: 70px; text-align: center;" value="${c.puntaje}" oninput="actualizarCompetencia(${idx}, 'puntaje', this.value)">
          </td>
          <td>
            <select class="select-edit" style="width: 100%;" onchange="actualizarCompetencia(${idx}, 'nivel', this.value)">
              <option value="Sobresaliente" ${c.nivel === 'Sobresaliente' ? 'selected' : ''}>Sobresaliente</option>
              <option value="Avanzado" ${c.nivel === 'Avanzado' ? 'selected' : ''}>Avanzado</option>
              <option value="Intermedio - Alto" ${c.nivel === 'Intermedio - Alto' ? 'selected' : ''}>Intermedio - Alto</option>
              <option value="Básico" ${c.nivel === 'Básico' ? 'selected' : ''}>Básico</option>
            </select>
          </td>
          <td style="text-align: center;">
            <button class="btn-act" style="background:#fee2e2;color:#dc2626;padding:4px 8px;" onclick="eliminarCompetencia(${idx})">🗑️</button>
          </td>
        `;
        tbody.appendChild(tr);
      });
    }

    function actualizarCompetencia(idx, campo, valor) {
      if (campo === "puntaje") {
        let num = parseFloat(valor);
        if (isNaN(num)) num = 0;
        if (num < 0) num = 0;
        if (num > 100) num = 100;
        competencias[idx].puntaje = num;
        if (num >= 90) competencias[idx].nivel = "Sobresaliente";
        else if (num >= 85) competencias[idx].nivel = "Avanzado";
        else if (num >= 75) competencias[idx].nivel = "Intermedio - Alto";
        else competencias[idx].nivel = "Básico";
      } else {
        competencias[idx][campo] = valor;
      }
      store.setItem("stem_competencias_v2", JSON.stringify(competencias));
      renderDashboard();
    }

    function agregarCompetencia() {
      const nuevoCod = "CMP" + String(competencias.length + 1).padStart(2, '0');
      competencias.push({
        cod: nuevoCod,
        nombre: "Nueva Competencia STEM",
        desc: "Criterios de evaluación y desarrollo formativo.",
        puntaje: 85,
        nivel: "Avanzado"
      });
      guardarCompetencias();
      mostrarToast("➕ Competencia añadida exitosamente.");
    }

    function eliminarCompetencia(idx) {
      if (confirm(`¿Eliminar la competencia "${competencias[idx].nombre}"?`)) {
        competencias.splice(idx, 1);
        guardarCompetencias();
        mostrarToast("🗑️ Competencia eliminada.");
      }
    }

    function guardarCompetencias() {
      store.setItem("stem_competencias_v2", JSON.stringify(competencias));
      mostrarToast("💾 Competencias guardadas con éxito.");
      actualizarTodasLasPaginas();
    }

    function restaurarCompetencias() {
      if (confirm("¿Restaurar las competencias STEM predeterminadas?")) {
        competencias = JSON.parse(JSON.stringify(COMPETENCIAS_INICIALES));
        guardarCompetencias();
      }
    }

    // 6. PROYECTOS & ODS (EDITABLE EN VIVO)
    function renderTablaProyectos() {
      const tbody = document.getElementById("tbodyProyectos");
      if (!tbody) return;
      tbody.innerHTML = "";
      proyectos.forEach((p, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><input type="text" class="input-edit" style="width: 80px; font-weight: 700;" value="${p.id}" onchange="actualizarProyecto(${idx}, 'id', this.value)"></td>
          <td><input type="text" class="input-edit" style="font-weight: 700;" value="${p.nombre}" onchange="actualizarProyecto(${idx}, 'nombre', this.value)"></td>
          <td>
            <select class="select-edit" style="width: 100%;" onchange="actualizarProyecto(${idx}, 'nivel', this.value)">
              ${NIVELES.map(n => `<option value="${n}" ${p.nivel === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </td>
          <td>
            <input type="text" list="dlODS" class="input-edit" value="${p.ods}" placeholder="Selecciona o escribe ODS..." onchange="actualizarProyecto(${idx}, 'ods', this.value)">
          </td>
          <td>
            <input type="text" list="dlDocentes" class="input-edit" value="${p.tutor}" placeholder="Docente tutor..." onchange="actualizarProyecto(${idx}, 'tutor', this.value)">
          </td>
          <td>
            <select class="select-edit" style="width: 100%;" onchange="actualizarProyecto(${idx}, 'estado', this.value)">
              <option value="Completado" ${p.estado === 'Completado' ? 'selected' : ''}>Completado</option>
              <option value="En Progreso" ${p.estado === 'En Progreso' ? 'selected' : ''}>En Progreso</option>
              <option value="Planificado" ${p.estado === 'Planificado' ? 'selected' : ''}>Planificado</option>
            </select>
          </td>
          <td style="text-align: center;">
            <button class="btn-act" style="background:#fee2e2;color:#dc2626;padding:4px 8px;" onclick="eliminarProyecto(${idx})">🗑️</button>
          </td>
        `;
        tbody.appendChild(tr);
      });
    }

    function actualizarProyecto(idx, campo, valor) {
      proyectos[idx][campo] = valor;
      store.setItem("stem_proyectos_v2", JSON.stringify(proyectos));
      renderDashboard();
    }

    function agregarProyecto() {
      const nuevoId = "PRY" + String(proyectos.length + 1).padStart(2, '0');
      proyectos.push({
        id: nuevoId,
        nombre: "Nuevo Proyecto de Innovación STEM",
        nivel: "Exploradores",
        ods: "ODS 9 - Industria e Innovación",
        tutor: "Carlos Ramirez",
        estado: "En Progreso"
      });
      guardarProyectos();
      mostrarToast("➕ Proyecto agregado exitosamente.");
    }

    function eliminarProyecto(idx) {
      if (confirm(`¿Eliminar el proyecto "${proyectos[idx].nombre}"?`)) {
        proyectos.splice(idx, 1);
        guardarProyectos();
        mostrarToast("🗑️ Proyecto eliminado.");
      }
    }

    function guardarProyectos() {
      store.setItem("stem_proyectos_v2", JSON.stringify(proyectos));
      mostrarToast("💾 Proyectos STEM guardados con éxito.");
      actualizarTodasLasPaginas();
    }

    function restaurarProyectos() {
      if (confirm("¿Restaurar los proyectos predeterminados del semillero?")) {
        proyectos = JSON.parse(JSON.stringify(PROYECTOS_INICIALES));
        guardarProyectos();
      }
    }

    // 7. TABLAS DINÁMICAS (PIVOT TABLES)
    function renderTablasDinamicas() {
      const total = estudiantes.length;

      // TD 1: Rendimiento por Nivel
      const nStats = {};
      NIVELES.forEach(n => nStats[n] = { sum: 0, count: 0 });
      estudiantes.forEach(e => {
        if (!nStats[e.nivel]) nStats[e.nivel] = { sum: 0, count: 0 };
        nStats[e.nivel].sum += calcProm(e);
        nStats[e.nivel].count++;
      });

      let htmlT1 = "<thead><tr><th>Nivel STEM</th><th style='text-align:center;'>Estudiantes</th><th style='text-align:right;'>Promedio Final</th></tr></thead><tbody>";
      NIVELES.forEach(n => {
        const c = nStats[n].count;
        const p = c > 0 ? (nStats[n].sum / c).toFixed(1) : "0.0";
        htmlT1 += `<tr><td><strong>${n}</strong></td><td style='text-align:center;'>${c}</td><td style='text-align:right;'><strong>${p}</strong></td></tr>`;
      });
      htmlT1 += "</tbody>";
      document.getElementById("ptNivelTable").innerHTML = htmlT1;

      // TD 2: Distribución Nivel
      let htmlT2 = "<thead><tr><th>Nivel STEM</th><th style='text-align:center;'>Total Alumnos</th><th style='text-align:right;'>% Participación</th></tr></thead><tbody>";
      NIVELES.forEach(n => {
        const c = nStats[n].count;
        const porc = total > 0 ? ((c / total) * 100).toFixed(1) : "0.0";
        htmlT2 += `<tr><td><strong>${n}</strong></td><td style='text-align:center;'>${c}</td><td style='text-align:right;'>${porc}%</td></tr>`;
      });
      htmlT2 += "</tbody>";
      document.getElementById("ptDistTable").innerHTML = htmlT2;

      // TD 3: Rendimiento Docente
      const dStats = {};
      docentes.forEach(d => dStats[d] = { sum: 0, count: 0 });
      estudiantes.forEach(e => {
        if (!dStats[e.docente]) dStats[e.docente] = { sum: 0, count: 0 };
        dStats[e.docente].sum += calcProm(e);
        dStats[e.docente].count++;
      });

      let htmlT3 = "<thead><tr><th>Docente Formador</th><th style='text-align:center;'>Estudiantes</th><th style='text-align:right;'>Promedio Notas</th></tr></thead><tbody>";
      docentes.forEach(d => {
        const dat = dStats[d] || { sum: 0, count: 0 };
        const c = dat.count;
        const p = c > 0 ? (dat.sum / c).toFixed(1) : "0.0";
        htmlT3 += `<tr><td><strong>${d}</strong></td><td style='text-align:center;'>${c}</td><td style='text-align:right;'><strong>${p}</strong></td></tr>`;
      });
      htmlT3 += "</tbody>";
      document.getElementById("ptDocTable").innerHTML = htmlT3;

      // TD 4: Comparativo Institución
      const iStats = {};
      instituciones.forEach(i => iStats[i] = { sumP: 0, sumA: 0, count: 0 });
      estudiantes.forEach(e => {
        if (!iStats[e.inst]) iStats[e.inst] = { sumP: 0, sumA: 0, count: 0 };
        iStats[e.inst].sumP += calcProm(e);
        iStats[e.inst].sumA += Number(e.asis);
        iStats[e.inst].count++;
      });

      let htmlT4 = "<thead><tr><th>Institución</th><th style='text-align:center;'>Estudiantes</th><th style='text-align:center;'>Promedio</th><th style='text-align:right;'>Asistencia %</th></tr></thead><tbody>";
      instituciones.forEach(i => {
        const idat = iStats[i] || { sumP: 0, sumA: 0, count: 0 };
        const c = idat.count;
        const p = c > 0 ? (idat.sumP / c).toFixed(1) : "0.0";
        const a = c > 0 ? (idat.sumA / c).toFixed(1) : "0.0";
        htmlT4 += `<tr><td><strong>${i}</strong></td><td style='text-align:center;'>${c}</td><td style='text-align:center;'>${p}</td><td style='text-align:right;'><strong>${a}%</strong></td></tr>`;
      });
      htmlT4 += "</tbody>";
      document.getElementById("ptInstTable").innerHTML = htmlT4;

      // TD 5: Asistencia por Nivel
      const aStats = {};
      NIVELES.forEach(n => aStats[n] = { sum: 0, count: 0 });
      estudiantes.forEach(e => {
        if (!aStats[e.nivel]) aStats[e.nivel] = { sum: 0, count: 0 };
        aStats[e.nivel].sum += Number(e.asis);
        aStats[e.nivel].count++;
      });

      let htmlT5 = "<thead><tr><th>Nivel STEM</th><th style='text-align:right;'>Promedio Asistencia</th></tr></thead><tbody>";
      NIVELES.forEach(n => {
        const c = aStats[n].count;
        const a = c > 0 ? (aStats[n].sum / c).toFixed(1) : "0.0";
        htmlT5 += `<tr><td><strong>${n}</strong></td><td style='text-align:right;'><strong>${a}%</strong></td></tr>`;
      });
      htmlT5 += "</tbody>";
      document.getElementById("ptAsisTable").innerHTML = htmlT5;

      // TD 7: Alertas Académicas
      const altStats = {};
      NIVELES.forEach(n => altStats[n] = { ok: 0, alerta: 0 });
      estudiantes.forEach(e => {
        if (!altStats[e.nivel]) altStats[e.nivel] = { ok: 0, alerta: 0 };
        if (calcProm(e) >= 70) altStats[e.nivel].ok++; else altStats[e.nivel].alerta++;
      });

      let htmlT7 = "<thead><tr><th>Nivel STEM</th><th style='text-align:center; color:#059669;'>OK</th><th style='text-align:center; color:#dc2626;'>ALERTA</th><th style='text-align:right;'>Total</th></tr></thead><tbody>";
      NIVELES.forEach(n => {
        const ok = altStats[n].ok;
        const al = altStats[n].alerta;
        htmlT7 += `<tr><td><strong>${n}</strong></td><td style='text-align:center; color:#059669; font-weight:700;'>${ok}</td><td style='text-align:center; color:#dc2626; font-weight:700;'>${al}</td><td style='text-align:right;'>${ok + al}</td></tr>`;
      });
      htmlT7 += "</tbody>";
      document.getElementById("ptAlertTable").innerHTML = htmlT7;
    }

    // 8. CERTIFICADOS
    function actualizarComboCertificados() {
      const select = document.getElementById("selectCertEst");
      if (!select) return;
      const actualId = select.value;

      select.innerHTML = "";
      estudiantes.forEach(e => {
        const opt = document.createElement("option");
        opt.value = e.id;
        opt.textContent = `${e.id} - ${e.nombre} (${e.nivel})`;
        select.appendChild(opt);
      });

      if (actualId && estudiantes.some(e => e.id === actualId)) {
        select.value = actualId;
      }
      actualizarVistaCertificado();
    }

    function togglePanelCertificado() {
      const p = document.getElementById("panelEditCert");
      if (!p) return;
      p.style.display = p.style.display === "none" ? "block" : "none";
      if (p.style.display === "block") {
        cargarPanelDesdePlantilla();
      }
    }

    function cargarPanelDesdePlantilla() {
      document.getElementById("cfgCertInst").value = certPlantilla.institucion || document.getElementById("certInstitucion").innerText;
      document.getElementById("cfgCertTitulo").value = certPlantilla.titulo || document.getElementById("certTitulo").innerText;
      document.getElementById("cfgCertSub").value = certPlantilla.subtitulo || document.getElementById("certSubtitulo").innerText;
      document.getElementById("cfgCertLugar").value = certPlantilla.lugarFecha || document.getElementById("certLugarFecha").innerText;
      document.getElementById("cfgCertSign1Nom").value = certPlantilla.tutorNom || document.getElementById("certTutor").innerText;
      document.getElementById("cfgCertSign1Cargo").value = certPlantilla.tutorCargo || document.getElementById("certTutorCargo").innerText;
      document.getElementById("cfgCertSign2Nom").value = certPlantilla.autoridadNom || document.getElementById("certAutoridad").innerText;
      document.getElementById("cfgCertSign2Cargo").value = certPlantilla.autoridadCargo || document.getElementById("certAutoridadCargo").innerText;
    }

    function sincronizarCertificadoDesdePanel() {
      certPlantilla.institucion = document.getElementById("cfgCertInst").value;
      certPlantilla.titulo = document.getElementById("cfgCertTitulo").value;
      certPlantilla.subtitulo = document.getElementById("cfgCertSub").value;
      certPlantilla.lugarFecha = document.getElementById("cfgCertLugar").value;
      certPlantilla.tutorNom = document.getElementById("cfgCertSign1Nom").value;
      certPlantilla.tutorCargo = document.getElementById("cfgCertSign1Cargo").value;
      certPlantilla.autoridadNom = document.getElementById("cfgCertSign2Nom").value;
      certPlantilla.autoridadCargo = document.getElementById("cfgCertSign2Cargo").value;

      document.getElementById("certInstitucion").innerHTML = certPlantilla.institucion;
      document.getElementById("certTitulo").innerText = certPlantilla.titulo;
      document.getElementById("certSubtitulo").innerText = certPlantilla.subtitulo;
      document.getElementById("certLugarFecha").innerText = certPlantilla.lugarFecha;
      document.getElementById("certTutor").innerText = certPlantilla.tutorNom;
      document.getElementById("certTutorCargo").innerText = certPlantilla.tutorCargo;
      document.getElementById("certAutoridad").innerText = certPlantilla.autoridadNom;
      document.getElementById("certAutoridadCargo").innerText = certPlantilla.autoridadCargo;
    }

    function guardarPlantillaCertificado() {
      // Recoger textos actuales del certificado
      certPlantilla.institucion = document.getElementById("certInstitucion").innerHTML;
      certPlantilla.titulo = document.getElementById("certTitulo").innerText;
      certPlantilla.subtitulo = document.getElementById("certSubtitulo").innerText;
      certPlantilla.intro = document.getElementById("certIntro").innerText;
      certPlantilla.textoLogro = document.getElementById("certTextoLogro").innerText;
      certPlantilla.lugarFecha = document.getElementById("certLugarFecha").innerText;
      certPlantilla.tutorNom = document.getElementById("certTutor").innerText;
      certPlantilla.tutorCargo = document.getElementById("certTutorCargo").innerText;
      certPlantilla.autoridadNom = document.getElementById("certAutoridad").innerText;
      certPlantilla.autoridadCargo = document.getElementById("certAutoridadCargo").innerText;

      store.setItem("stem_cert_plantilla_v2", JSON.stringify(certPlantilla));
      mostrarToast("💾 Plantilla y textos del certificado guardados con éxito.");
    }

    function restaurarPlantillaCertificado() {
      if (confirm("¿Restaurar los textos oficiales y encabezados predeterminados del certificado?")) {
        certPlantilla = JSON.parse(JSON.stringify(CERT_PLANTILLA_INICIAL));
        store.setItem("stem_cert_plantilla_v2", JSON.stringify(certPlantilla));
        aplicarPlantillaEnCertificado();
        if (document.getElementById("panelEditCert").style.display === "block") {
          cargarPanelDesdePlantilla();
        }
        mostrarToast("🔄 Plantilla restablecida a valores oficiales.");
      }
    }

    function aplicarPlantillaEnCertificado() {
      if (!certPlantilla.institucion) return;
      document.getElementById("certInstitucion").innerHTML = certPlantilla.institucion;
      document.getElementById("certTitulo").innerText = certPlantilla.titulo;
      document.getElementById("certSubtitulo").innerText = certPlantilla.subtitulo;
      if (certPlantilla.intro) document.getElementById("certIntro").innerText = certPlantilla.intro;
      if (certPlantilla.textoLogro) document.getElementById("certTextoLogro").innerText = certPlantilla.textoLogro;
      if (certPlantilla.lugarFecha) document.getElementById("certLugarFecha").innerText = certPlantilla.lugarFecha;
      if (certPlantilla.tutorNom) document.getElementById("certTutor").innerText = certPlantilla.tutorNom;
      if (certPlantilla.tutorCargo) document.getElementById("certTutorCargo").innerText = certPlantilla.tutorCargo;
      if (certPlantilla.autoridadNom) document.getElementById("certAutoridad").innerText = certPlantilla.autoridadNom;
      if (certPlantilla.autoridadCargo) document.getElementById("certAutoridadCargo").innerText = certPlantilla.autoridadCargo;
    }

    function actualizarVistaCertificado() {
      aplicarPlantillaEnCertificado();

      const select = document.getElementById("selectCertEst");
      if (!select) return;
      const estId = select.value;
      const est = estudiantes.find(e => e.id === estId) || estudiantes[0];
      if (!est) return;

      const prom = calcProm(est);
      const aprobado = prom >= 70;

      document.getElementById("certNombre").textContent = est.nombre.toUpperCase();
      document.getElementById("certDoc").textContent = docVista(est.doc);
      document.getElementById("certNivel").textContent = "NIVEL " + est.nivel.toUpperCase();
      document.getElementById("certNota").textContent = prom.toFixed(1);
      document.getElementById("certAsis").textContent = est.asis + "%";
      document.getElementById("certCohorte").textContent = est.cohorte;
      
      // Si el usuario no ha sobreescrito el nombre del tutor con plantilla personalizada, usar el docente del alumno
      if (!certPlantilla.tutorNom || certPlantilla.tutorNom === "Coordinador STEM") {
        document.getElementById("certTutor").textContent = est.docente;
      }

      const estadoEl = document.getElementById("certEstado");
      estadoEl.textContent = aprobado ? "APROBADO" : "EN RECUPERACIÓN";
      estadoEl.style.color = aprobado ? "#059669" : "#dc2626";
    }

    // PESTAÑAS (TABS) SWITCHER
    function mostrarPestaña(tabId, btn) {
      document.querySelectorAll(".tab-content").forEach(c => c.classList.remove("active"));
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));

      const target = document.getElementById(tabId);
      if (target) target.classList.add("active");
      if (btn) btn.classList.add("active");

      pestanaActiva = tabId;
      const label = btn ? btn.querySelector("span:last-child").textContent : tabId;
      document.getElementById("activeTabLabel").textContent = label;

      actualizarTodasLasPaginas();
    }

    // EXPORTAR A CSV
    function exportarCSV() {
      let csv = "ID,Nombre,Documento,Edad,Genero,Institucion,Nivel,Docente,Cohorte,Diagnostico,Reto1,Parcial,Proyecto,Sustentacion,Asistencia,PromedioFinal,EstadoAcademico,AlertaAsistencia\n";
      estudiantes.forEach(e => {
        const p = calcProm(e);
        const estA = calcEstado(p);
        const estAs = calcAsisEstado(e.asis);
        csv += `"${e.id}","${e.nombre}","${e.doc}",${e.edad},"${e.gen}","${e.inst}","${e.nivel}","${e.docente}","${e.cohorte}",${e.diag},${e.reto1},${e.parcial},${e.proy},${e.sust},${e.asis}%,${p},"${estA}","${estAs}"\n`;
      });

      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Base_Consolidada_STEM.csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      mostrarToast("📥 Base consolidada descargada en CSV.");
    }

    function mostrarToast(msg) {
      const t = document.getElementById("toast");
      t.textContent = msg;
      t.className = "show";
      setTimeout(() => { t.className = t.className.replace("show", ""); }, 2500);
    }


    // ===== DATOS DE MENORES: el documento se enmascara si no hay sesión de editor =====
    function docVista(d) {
      d = String(d == null ? "" : d);
      if (store.puedeEditar() || d.length < 4) return d;
      return "•".repeat(d.length - 3) + d.slice(-3);
    }

    // ===== ORDENAR =====
    function ordenarEstudiantes(criterio) {
      if (!criterio) return;
      const t = e => String(e.nombre || "").trim().split(/\s+/);
      const clave = {
        apellido: e => t(e)[0] || "",
        nombre: e => t(e).slice(-1)[0] || "",
        doc: e => Number(String(e.doc).replace(/\D/g, "")) || 0
      }[criterio];
      estudiantes.sort((a, b) => {
        const x = clave(a), y = clave(b);
        return typeof x === "number" ? x - y : String(x).localeCompare(String(y), "es", { sensitivity: "base" });
      });
      actualizarTodasLasPaginas();
    }

    // ===== RESPALDO =====
    function descargarRespaldo(silencioso) {
      const datos = { version: 1, fecha: new Date().toISOString(), estudiantes, instituciones, docentes, competencias, proyectos, certPlantilla, sesiones };
      const blob = new Blob([JSON.stringify(datos, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "respaldo_semillero_" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      if (!silencioso) mostrarToast("🗄️ Respaldo descargado.");
    }
    function restaurarRespaldo(inp) {
      const f = inp.files[0]; inp.value = "";
      if (!f) return;
      if (!store.puedeEditar()) { mostrarToast("🔒 Inicia sesión para restaurar."); return; }
      const r = new FileReader();
      r.onload = () => {
        try {
          const d = JSON.parse(r.result);
          if (!Array.isArray(d.estudiantes)) throw new Error("formato");
          if (!confirm("Se reemplazarán TODOS los datos actuales por los del respaldo (" + d.estudiantes.length + " estudiantes). ¿Continuar?")) return;
          estudiantes = d.estudiantes; instituciones = d.instituciones || instituciones; docentes = d.docentes || docentes;
          competencias = d.competencias || competencias; proyectos = d.proyectos || proyectos; certPlantilla = d.certPlantilla || certPlantilla; sesiones = d.sesiones || sesiones;
          guardarCambios();
        } catch (e) { mostrarToast("⚠️ El archivo no es un respaldo válido."); }
      };
      r.readAsText(f);
    }

    // ===== IMPORTAR EXCEL / CSV =====
    function importarEstudiantes(inp) {
      const f = inp.files[0]; inp.value = "";
      if (!f) return;
      if (!store.puedeEditar()) { mostrarToast("🔒 Inicia sesión para importar."); return; }
      if (typeof XLSX === "undefined") { mostrarToast("⚠️ No se pudo cargar el lector de Excel. Revisa tu conexión."); return; }
      const r = new FileReader();
      r.onload = () => {
        try {
          const wb = XLSX.read(r.result, { type: "array" });
          const filas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
          const norm = k => String(k).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
          let n = 0, omitidas = 0;
          const docsExistentes = new Set(estudiantes.map(e => String(e.doc)));
          let sig = estudiantes.reduce((m, e) => Math.max(m, parseInt(String(e.id).replace(/\D/g, "")) || 0), 0);
          filas.forEach(fila => {
            const c = {}; Object.keys(fila).forEach(k => c[norm(k)] = fila[k]);
            const nombre = String(c["nombre"] || c["nombre completo"] || c["estudiante"] || "").trim();
            if (!nombre) { omitidas++; return; }
            const doc = String(c["documento"] || c["doc"] || c["identificacion"] || "").trim();
            if (doc && docsExistentes.has(doc)) { omitidas++; return; }
            docsExistentes.add(doc);
            sig++;
            const inst = String(c["institucion"] || "").trim() || "NN";
            const docente = String(c["docente"] || "").trim() || docentes[0] || "Por Asignar";
            estudiantes.push({
              id: "EST" + String(sig).padStart(3, "0"), nombre, doc,
              edad: Number(c["edad"]) || 0, gen: String(c["genero"] || "M").trim().toUpperCase().slice(0, 1) || "M",
              inst, nivel: String(c["nivel"] || c["nivel stem"] || "Exploradores").trim(), docente, cohorte: String(c["cohorte"] || "2026-1"),
              est: "Activo", diag: 0, reto1: 0, parcial: 0, proy: 0, sust: 0, asis: 100
            });
            if (!instituciones.includes(inst)) instituciones.push(inst);
            if (!docentes.includes(docente)) docentes.push(docente);
            n++;
          });
          guardarCambios();
          mostrarToast("📤 " + n + " estudiantes importados" + (omitidas ? " (" + omitidas + " omitidos: sin nombre o documento repetido)" : "."));
        } catch (e) { console.error(e); mostrarToast("⚠️ No se pudo leer el archivo."); }
      };
      r.readAsArrayBuffer(f);
    }

    // Combina cambios de dos editores (tres vías: versión base, la mía y la remota)
    function fusionar(base, local, remoto) {
      const idDe = x => (x && typeof x === "object") ? (x.id ?? x.cod ?? x.codigo ?? JSON.stringify(x)) : x;
      if (Array.isArray(local) && Array.isArray(remoto)) {
        const b = new Map((Array.isArray(base) ? base : []).map(x => [idDe(x), JSON.stringify(x)]));
        const l = new Map(local.map(x => [idDe(x), x]));
        const res = remoto.filter(x => !(b.has(idDe(x)) && !l.has(idDe(x))));   // respeta lo que yo borré
        const pos = new Map(res.map((x, i) => [idDe(x), i]));
        l.forEach((x, id) => {
          if (!b.has(id) || b.get(id) !== JSON.stringify(x)) { if (pos.has(id)) res[pos.get(id)] = x; else res.push(x); }
        });
        return res;
      }
      if (local && remoto && typeof local === "object" && typeof remoto === "object") {
        const res = { ...remoto }, b = base || {};
        Object.keys(local).forEach(k => { if (JSON.stringify(local[k]) !== JSON.stringify(b[k])) res[k] = local[k]; });
        return res;
      }
      return local;
    }

    // ===== ASISTENCIA POR SESIÓN =====
    let sesiones = [];
    function cargarSesiones() { try { sesiones = JSON.parse(store.getItem("stem_sesiones_v1") || "[]"); } catch (e) { sesiones = []; } }
    function recalcularAsistencia() {
      estudiantes.forEach(e => {
        const ses = sesiones.filter(s => s.nivel === e.nivel);
        if (ses.length) e.asis = Math.round(1000 * (ses.length - ses.filter(s => s.ausentes.includes(e.id)).length) / ses.length) / 10;
      });
    }
    function abrirAsistencia() {
      if (!store.puedeEditar()) { mostrarToast("🔒 Inicia sesión para registrar asistencia."); return; }
      document.getElementById("asFecha").value = new Date().toISOString().slice(0, 10);
      document.getElementById("asNivel").innerHTML = [...new Set(estudiantes.map(e => e.nivel))].map(n => `<option>${n}</option>`).join("");
      document.getElementById("asOverlay").style.display = "flex";
      dibujarAsistencia();
    }
    function cerrarAsistencia() { document.getElementById("asOverlay").style.display = "none"; }
    function dibujarAsistencia() {
      const f = document.getElementById("asFecha").value, n = document.getElementById("asNivel").value;
      const ses = sesiones.find(s => s.fecha === f && s.nivel === n);
      document.getElementById("asResumen").textContent = sesiones.filter(s => s.nivel === n).length + " sesión(es) registradas en este nivel" + (ses ? " · esta fecha ya tiene registro (se reemplazará)" : "");
      document.getElementById("asLista").innerHTML = estudiantes.filter(e => e.nivel === n).map(e =>
        `<label style="display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid #e2e8f0;font-size:14px;"><input type="checkbox" data-id="${e.id}" ${ses && ses.ausentes.includes(e.id) ? "" : "checked"} style="width:20px;height:20px;"> ${e.nombre}</label>`).join("") || "<em>No hay estudiantes en este nivel.</em>";
    }
    function guardarAsistencia() {
      const fecha = document.getElementById("asFecha").value, nivel = document.getElementById("asNivel").value;
      if (!fecha || !nivel) return;
      const ausentes = [...document.querySelectorAll("#asLista input:not(:checked)")].map(i => i.dataset.id);
      sesiones = sesiones.filter(s => !(s.fecha === fecha && s.nivel === nivel));
      sesiones.push({ id: "S" + Date.now(), fecha, nivel, ausentes });
      sesiones.sort((a, b) => a.fecha.localeCompare(b.fecha));
      recalcularAsistencia();
      cerrarAsistencia();
      guardarCambios();
    }

    // ===== CERTIFICADOS MASIVOS POR NIVEL =====
    function imprimirCertificadosNivel() {
      const nivel = document.getElementById("selCertNivel").value;
      const lista = estudiantes.filter(e => e.nivel === nivel && calcEstado(calcProm(e)) === "OK");
      if (!lista.length) { mostrarToast("No hay estudiantes aprobados en el nivel " + nivel + "."); return; }
      const sel = document.getElementById("selectCertEst"), previo = sel.value;
      const cont = document.getElementById("certMasivo"); cont.innerHTML = "";
      lista.forEach(e => {
        sel.value = e.id; actualizarVistaCertificado();
        const c = document.getElementById("certPreview").cloneNode(true);
        c.removeAttribute("id");
        c.querySelectorAll("[id]").forEach(x => x.removeAttribute("id"));
        c.querySelectorAll("[contenteditable]").forEach(x => x.removeAttribute("contenteditable"));
        cont.appendChild(c);
      });
      sel.value = previo; actualizarVistaCertificado();
      document.body.classList.add("imprimir-masivo");
      window.onafterprint = () => { document.body.classList.remove("imprimir-masivo"); cont.innerHTML = ""; window.onafterprint = null; };
      window.print();
    }

    // Actualización automática: los datos se refrescan solos cada 45 s si no estás escribiendo
    setInterval(async () => {
      const a = document.activeElement;
      if (store.pend.size || !store.remoto || (a && (/INPUT|SELECT|TEXTAREA/.test(a.tagName) || a.isContentEditable))) return;
      if (document.querySelector("#asOverlay[style*='flex'], #hiOverlay[style*='flex'], #loginOverlay[style*='flex']")) return;
      await store.cargar(); cargarEstado(); store.actualizarUI();
    }, 45000);

    // ===== FOTOS DE ESTUDIANTES (Supabase Storage, bucket "fotos") =====
    // Las fotos solo se muestran a editores con sesión (son datos de menores).
    function fotoHtml(e, idx) {
      if (!store.puedeEditar()) return "";
      const vista = e.foto
        ? `<img src="${e.foto}" alt="" style="width:34px;height:34px;border-radius:50%;object-fit:cover;display:block;">`
        : `<span style="width:34px;height:34px;border-radius:50%;background:#e2e8f0;display:flex;align-items:center;justify-content:center;">📷</span>`;
      return `<label title="Subir o cambiar foto" style="cursor:pointer;flex:none;">${vista}<input type="file" accept="image/*" style="display:none" onchange="subirFoto(${idx}, this)"></label>`;
    }
    function reducirImagen(file, max) {
      return new Promise((ok, mal) => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          c.toBlob(b => b ? ok(b) : mal(new Error("blob")), "image/jpeg", 0.8);
        };
        img.onerror = () => mal(new Error("imagen"));
        img.src = URL.createObjectURL(file);
      });
    }
    async function subirFoto(idx, inp) {
      const f = inp.files[0]; inp.value = "";
      if (!f || !store.puedeEditar()) return;
      const e = estudiantes[idx];
      try {
        const blob = await reducirImagen(f, 320);
        await store._tokenVigente();
        const ruta = e.id + "-" + Math.random().toString(36).slice(2, 10) + ".jpg";
        const r = await fetch(`${SUPABASE_URL}/storage/v1/object/fotos/${ruta}`, {
          method: "POST", headers: { ...store._h(), "Content-Type": "image/jpeg", "x-upsert": "true" }, body: blob
        });
        if (!r.ok) throw new Error(r.status + " " + (await r.text()));
        borrarFoto(e.fotoPath);
        e.foto = `${SUPABASE_URL}/storage/v1/object/public/fotos/${ruta}`; e.fotoPath = ruta;
        guardarCambios();
      } catch (err) { console.error(err); mostrarToast("⚠️ No se pudo subir la foto. ¿Ya ejecutaste supabase_fotos.sql?"); }
    }
    function borrarFoto(ruta) {
      if (!ruta || !store.puedeEditar()) return;
      fetch(`${SUPABASE_URL}/storage/v1/object/fotos/${ruta}`, { method: "DELETE", headers: store._h() }).catch(() => {});
    }

    // ===== HISTORIAL DE CAMBIOS =====
    const NOMBRES_DATOS = { stem_estudiantes_v3: "Estudiantes", stem_instituciones_v3: "Instituciones", stem_docentes_v2: "Docentes",
      stem_competencias_v2: "Competencias", stem_proyectos_v2: "Proyectos", stem_cert_plantilla_v2: "Plantilla de certificado", stem_sesiones_v1: "Asistencia" };
    async function abrirHistorial() {
      if (!store.puedeEditar()) { mostrarToast("🔒 Inicia sesión para ver el historial."); return; }
      document.getElementById("hiOverlay").style.display = "flex";
      const cont = document.getElementById("hiLista");
      cont.textContent = "Cargando…";
      try {
        await store._tokenVigente();
        const r = await fetch(`${SUPABASE_URL}/rest/v1/stem_historial?select=id,key,usuario,cambiado_en&order=cambiado_en.desc&limit=60`, { headers: store._h() });
        if (!r.ok) throw new Error(r.status);
        const filas = await r.json();
        cont.innerHTML = filas.map(h => `<div style="display:flex;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid #e2e8f0;font-size:13px;">
          <div style="flex:1;"><strong>${NOMBRES_DATOS[h.key] || h.key}</strong><br><span style="color:#64748b;">${new Date(h.cambiado_en).toLocaleString("es-CO")} · ${h.usuario || "—"}</span></div>
          <button class="btn-act btn-act-outline" onclick="restaurarVersion(${h.id})">↩️ Restaurar</button></div>`).join("") || "Aún no hay cambios registrados.";
      } catch (e) { cont.textContent = "No se pudo cargar. ¿Ya ejecutaste supabase_historial.sql?"; }
    }
    function cerrarHistorial() { document.getElementById("hiOverlay").style.display = "none"; }
    async function restaurarVersion(id) {
      try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/stem_historial?id=eq.${id}&select=key,value`, { headers: store._h() });
        const h = (await r.json())[0];
        if (!h) throw new Error("no existe");
        if (!confirm("¿Restaurar «" + (NOMBRES_DATOS[h.key] || h.key) + "» a esta versión? Reemplaza los datos actuales de ese apartado.")) return;
        store.setItem(h.key, JSON.stringify(h.value));
        cargarEstado();
        cerrarHistorial();
        mostrarToast("↩️ Versión restaurada.");
      } catch (e) { mostrarToast("⚠️ No se pudo restaurar esa versión."); }
    }

    // INICIALIZACIÓN
    window.onload = async function() {
      await store.cargar();
      cargarEstado();
      store.actualizarUI();
    };
  