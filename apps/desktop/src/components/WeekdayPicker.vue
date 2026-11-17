<script setup lang="ts">
import { REMINDER_WEEKDAYS } from "../desktop/reminders";

const weekdays = defineModel<number[]>({ required: true });
defineProps<{ label?: string }>();
const emit = defineEmits<{ change: [] }>();
</script>

<template>
  <fieldset class="weekdays">
    <legend>{{ label || "重复日期" }}</legend>
    <label v-for="day in REMINDER_WEEKDAYS" :key="day.value" :class="{ selected: weekdays.includes(day.value) }">
      <input v-model="weekdays" type="checkbox" :value="day.value" @change="emit('change')" />
      <span>{{ day.label }}</span>
    </label>
  </fieldset>
</template>

<style scoped>
.weekdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; border: 0; padding: 0; margin: 12px 0 0; min-width: 0; }
legend { margin-bottom: 7px; font-size: 12px; color: #787780; }
label { position: relative; display: grid; place-items: center; height: 32px; border: 1px solid #e5e5e8; border-radius: 6px; color: #75747e; background: #fff; font-size: 12px; cursor: pointer; }
label.selected { border-color: #e89bac; background: #fff0f4; color: #a74160; }
input { position: absolute; width: 1px; height: 1px; opacity: 0; }
label:focus-within { outline: 2px solid #b74769; outline-offset: 2px; }
@media (max-width: 360px) {
  .weekdays { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
</style>
