import Store from "electron-store";
import { randomUUID } from "node:crypto";
import {
  MULTIVIEW_GROUP_LIMIT,
  validateMultiviewGroup,
  validateMultiviewGroupId,
} from "../../shared/multiview-groups.mjs";

export class MultiviewGroups {
  constructor(store = new Store({ name: "roundhouse-multiview-groups", defaults: { groups: [] } })) {
    this.store = store;
  }
  list() {
    const stored = this.store.get("groups");
    return (Array.isArray(stored) ? stored : []).slice(0, MULTIVIEW_GROUP_LIMIT).flatMap((group) => {
      try {
        return group.id ? [validateMultiviewGroup(group)] : [];
      } catch {
        return [];
      }
    });
  }
  save(input) {
    const group = validateMultiviewGroup(input);
    const groups = this.list();
    const index = group.id ? groups.findIndex((item) => item.id === group.id) : -1;
    if (group.id && index < 0) throw new Error("This multiview group no longer exists.");
    if (index < 0 && groups.length >= MULTIVIEW_GROUP_LIMIT) throw new Error("Up to 50 multiview groups can be saved.");
    const saved = { ...group, id: group.id || randomUUID() };
    if (index < 0) groups.push(saved);
    else groups[index] = saved;
    this.store.set("groups", groups);
    return groups;
  }
  remove(id) {
    validateMultiviewGroupId(id);
    const groups = this.list().filter((group) => group.id !== id);
    this.store.set("groups", groups);
    return groups;
  }
}
