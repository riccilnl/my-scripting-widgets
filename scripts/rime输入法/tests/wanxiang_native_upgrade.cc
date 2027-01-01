// Real native engine reused for the entire installer migration test.
// No phone or live profile; the caller supplies a disposable scheme/user dir.
#include <rime_api.h>
#include <rime/schema.h>
#include <rime/gear/grammar.h>
#include <cmath>
#include <iostream>
#include <memory>
#include <string>
#include <dlfcn.h>

int main(int argc, char** argv) {
  if (argc != 3) return 2;
  const auto lua = getenv("RIME_LUA_PLUGIN"), octagram = getenv("RIME_OCTAGRAM_PLUGIN");
  if (!lua || !octagram || !dlopen(lua, RTLD_NOW | RTLD_GLOBAL) || !dlopen(octagram, RTLD_NOW | RTLD_GLOBAL)) return 3;
  auto api = rime_get_api();
  RIME_STRUCT(RimeTraits, traits);
  const char* modules[] = {"default", "deployer", "lua", "octagram", nullptr};
  traits.shared_data_dir = argv[1]; traits.user_data_dir = argv[2];
  traits.app_name = "rime.upgrade_fixture"; traits.distribution_name = "upgrade";
  traits.distribution_code_name = "upgrade"; traits.distribution_version = "1";
  traits.modules = modules; traits.min_log_level = 2;
  api->setup(&traits); api->initialize(&traits);
  {
    rime::Schema schema("wanxiang_lite");
    auto component = rime::Grammar::Require("grammar");
    std::unique_ptr<rime::Grammar> grammar(component ? component->Create(schema.config()) : nullptr);
    if (!grammar) return 4;
    double a = grammar->Query("以后会有", "机会", true), b = grammar->Query("以后会有", "几乎", true);
    if (!std::isfinite(a) || !std::isfinite(b) || std::abs(a-b)<1e-6) return 5;
    std::cout << "GRAMMAR\t" << a << "\t" << b << std::endl;
  }
  std::string command;
  while (std::getline(std::cin, command)) {
    if (command == "quit") break;
    if (command == "restart") {
      api->finalize();
      api->initialize(&traits);
      std::cout<<"RESTART"<<std::endl;
      continue;
    }
    if (command == "deploy" || command == "full") {
      const bool started = api->start_maintenance(command == "full");
      if (started) api->join_maintenance_thread();
      std::cout << "DEPLOY\t" << started << std::endl;
      continue;
    }
    if (command.rfind("probe ",0)!=0) return 6;
    auto session = api->create_session();
    if (!session || !api->select_schema(session,"wanxiang_lite")) return 7;
    api->set_option(session,"ascii_mode",False);
    api->set_option(session,"user_predict_post",True);
    std::cout<<"PROBE";
    for (const auto key : {"rime_typo_translator","rime_typo_filter","rime_typo_probe"}) {
      char value[256]={}; api->get_property(session,key,value,sizeof(value));
      std::cout<<"\t"<<value;
    }
    for (char key : command.substr(6)) {
      api->process_key(session,key,0);
      RIME_STRUCT(RimeContext, ctx); api->get_context(session,&ctx); api->free_context(&ctx);
    }
    RIME_STRUCT(RimeContext, menu); api->get_context(session,&menu);
    std::cout<<"\t";
    for(int i=0;i<menu.menu.num_candidates;i++) {
      if(i) std::cout<<"|"; std::cout<<menu.menu.candidates[i].text;
    }
    api->free_context(&menu);
    api->process_key(session,32,0);
    RIME_STRUCT(RimeCommit, commit);
    std::cout<<"\t";
    if (api->get_commit(session,&commit)) {std::cout<<commit.text; api->free_commit(&commit);}
    std::cout<<std::endl;
    api->destroy_session(session);
  }
  api->finalize();
}
