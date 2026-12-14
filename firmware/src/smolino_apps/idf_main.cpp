// smolino: ESP-IDF entry point, env amoled216-m3 (contract L stage B, named in stage C,
// docs/decisions/0008). Calls the status app's setup() once and loop() forever, the job
// the Arduino core did in the Arduino build.
//
// The main task is the loop task: sdkconfig puts it on core 1 with an 8192-byte stack
// (tools/smolino/idf/sdkconfig.defaults), the values of the Arduino loop task
// (CONFIG_ARDUINO_RUNNING_CORE 1, CONFIG_ARDUINO_LOOP_STACK_SIZE 8192 in the Arduino
// libs' qio_opi sdkconfig.h). Not subscribed to the task watchdog, as the Arduino loop
// task is not (only CPU0's idle task is watched, CONFIG_ESP_TASK_WDT_CHECK_IDLE_TASK_CPU0).
//
// NVS first, as the Arduino core does before setup() (esp32-hal-misc.c:336-351 in
// framework-arduinoespressif32 4.30312.261024, Apache-2.0, read for behaviour only):
// nvs_flash_init(); on "no free pages" or "new version found" the partition is erased
// and initialised again. With the same IDF v5.5.5 neither should happen on a board that
// ran the Arduino build (0008 §1.5).
#include <esp_err.h>
#include <nvs_flash.h>

void setup();
void loop();

extern "C" void app_main(void) {
  esp_err_t err = nvs_flash_init();
  if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    if (nvs_flash_erase() == ESP_OK) nvs_flash_init();
  }
  setup();
  for (;;) loop();
}
