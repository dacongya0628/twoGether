<script setup lang="ts">
import { onMounted } from "vue";
import PetWindow from "./views/PetWindow.vue";
import PanelWindow from "./views/PanelWindow.vue";
import InboxImageWindow from "./views/InboxImageWindow.vue";

const params = new URLSearchParams(window.location.search);
const windowName = params.get("window") === "image" ? "image" : params.get("window") === "panel" ? "panel" : "pet";

onMounted(() => {
  document.documentElement.classList.add(`window-${windowName}`);
  document.body.classList.add(`window-${windowName}`);
});
</script>

<template>
  <PetWindow v-if="windowName === 'pet'" />
  <PanelWindow v-else-if="windowName === 'panel'" />
  <InboxImageWindow v-else />
</template>
