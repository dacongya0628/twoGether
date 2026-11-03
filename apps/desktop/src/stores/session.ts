import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  AuthTokens,
  CharacterAppearance,
  PublicBinding,
  PublicCharacter,
  PublicUser,
} from "@twogether/shared";
import * as authApi from "../api/auth";
import * as charactersApi from "../api/characters";
import * as bindingsApi from "../api/bindings";
import { ApiError } from "../api/client";
import { loadTokens, saveTokens } from "../desktop/session-storage";

export const useSessionStore = defineStore("session", () => {
  const bootstrapped = ref(false);
  const loading = ref(false);
  const error = ref("");
  const user = ref<PublicUser | null>(null);
  const tokens = ref<AuthTokens | null>(null);
  const character = ref<PublicCharacter | null>(null);
  const partner = ref<PublicCharacter | null>(null);
  const binding = ref<PublicBinding | null>(null);
  const lastInviteCode = ref("");

  const isLoggedIn = computed(() => Boolean(tokens.value?.accessToken && user.value));
  const hasCharacter = computed(() => Boolean(character.value));

  async function bootstrap() {
    loading.value = true;
    error.value = "";
    try {
      const saved = await loadTokens();
      if (!saved) return;
      tokens.value = saved;
      await refreshProfile();
    } catch (err) {
      tokens.value = null;
      user.value = null;
      await saveTokens(null);
      error.value = err instanceof Error ? err.message : "会话恢复失败";
    } finally {
      bootstrapped.value = true;
      loading.value = false;
    }
  }

  async function applyAuth(result: { user: PublicUser; tokens: AuthTokens }) {
    user.value = result.user;
    tokens.value = result.tokens;
    await saveTokens(result.tokens);
    await refreshProfile();
  }

  async function register(username: string, password: string, nickname: string) {
    loading.value = true;
    error.value = "";
    try {
      const result = await authApi.register({ username, password, nickname });
      await applyAuth(result);
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function login(username: string, password: string) {
    loading.value = true;
    error.value = "";
    try {
      const result = await authApi.login({ username, password });
      await applyAuth(result);
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function logout() {
    try {
      if (tokens.value?.accessToken) {
        await authApi.logout(tokens.value.accessToken);
      }
    } catch {
      // ignore logout network errors
    }
    user.value = null;
    tokens.value = null;
    character.value = null;
    partner.value = null;
    binding.value = null;
    lastInviteCode.value = "";
    await saveTokens(null);
  }

  async function createCharacter(appearance: CharacterAppearance) {
    if (!tokens.value) return;
    loading.value = true;
    error.value = "";
    try {
      character.value = await charactersApi.createCharacter(
        tokens.value.accessToken,
        appearance,
      );
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function createInvite() {
    if (!tokens.value) return;
    loading.value = true;
    error.value = "";
    try {
      const invite = await bindingsApi.createInvitation(tokens.value.accessToken);
      lastInviteCode.value = invite.code;
      return invite;
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function acceptInvite(code: string) {
    if (!tokens.value) return;
    loading.value = true;
    error.value = "";
    try {
      binding.value = await bindingsApi.acceptInvitation(
        tokens.value.accessToken,
        code,
      );
      partner.value = await charactersApi.getPartnerCharacter(tokens.value.accessToken);
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function clearBinding() {
    if (!tokens.value) return;
    loading.value = true;
    error.value = "";
    try {
      await bindingsApi.unbind(tokens.value.accessToken);
      binding.value = null;
      partner.value = null;
    } catch (err) {
      error.value = toMessage(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function refreshProfile() {
    if (!tokens.value) return;
    const access = tokens.value.accessToken;
    user.value = await authApi.getMe(access);

    try {
      character.value = await charactersApi.getMyCharacter(access);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CHARACTER_NOT_FOUND") {
        character.value = null;
      } else {
        throw err;
      }
    }

    try {
      binding.value = await bindingsApi.getCurrentBinding(access);
      partner.value = await charactersApi.getPartnerCharacter(access);
    } catch (err) {
      if (err instanceof ApiError && err.code === "NOT_BOUND") {
        binding.value = null;
        partner.value = null;
      } else {
        throw err;
      }
    }
  }

  return {
    bootstrapped,
    loading,
    error,
    user,
    tokens,
    character,
    partner,
    binding,
    lastInviteCode,
    isLoggedIn,
    hasCharacter,
    bootstrap,
    register,
    login,
    logout,
    createCharacter,
    createInvite,
    acceptInvite,
    clearBinding,
    refreshProfile,
  };
});

function toMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "请求失败";
}
