# deepagents-acp

## 0.1.48

### Patch Changes

- Updated dependencies [[`4d2113e`](https://github.com/langchain-ai/deepagentsjs/commit/4d2113ec2e7d573199580b8bdfabe84da70ed140), [`1ce95e9`](https://github.com/langchain-ai/deepagentsjs/commit/1ce95e9d303e09df0b653f995a86bec36d09858d), [`67d3c5f`](https://github.com/langchain-ai/deepagentsjs/commit/67d3c5f607a8b648f8841205eadd48655b90c92f), [`46e4f33`](https://github.com/langchain-ai/deepagentsjs/commit/46e4f33f7257e11549ded515ccef8d00410ac3c2), [`ec707e1`](https://github.com/langchain-ai/deepagentsjs/commit/ec707e1370c07f74e0263d9e0c01b79db5556c9f), [`f77c1ff`](https://github.com/langchain-ai/deepagentsjs/commit/f77c1fff1185bd40f82f6633fe0c40c82960e500)]:
  - deepagents@1.18.0

## 0.1.47

### Patch Changes

- Updated dependencies [[`20d3ecd`](https://github.com/langchain-ai/deepagentsjs/commit/20d3ecd9d9b6fb056c5b72727e13f2b6eeaf64ea), [`147e3fc`](https://github.com/langchain-ai/deepagentsjs/commit/147e3fc9c89adf1a7adf4b97c0ed7fd599db4311)]:
  - deepagents@1.17.3

## 0.1.46

### Patch Changes

- [#1102](https://github.com/langchain-ai/deepagentsjs/pull/1102) [`9bd1bc4`](https://github.com/langchain-ai/deepagentsjs/commit/9bd1bc4e66069af7fce4e7ca69074e44c2ae79e0) Thanks [@hntrl](https://github.com/hntrl)! - fix(acp): change the CLI's default model from `claude-sonnet-4-5-20250929` to `claude-sonnet-4-6`, because Anthropic retires Claude Sonnet 4.5 on the Claude API on November 30, 2026
- Updated dependencies [[`680b097`](https://github.com/langchain-ai/deepagentsjs/commit/680b097afe19f813547ef8e539a9a5ac3d1a4061), [`c75cefa`](https://github.com/langchain-ai/deepagentsjs/commit/c75cefac3d616a631542f97b592229fdafdbae80), [`61b0f0e`](https://github.com/langchain-ai/deepagentsjs/commit/61b0f0e3519e4758ae3a1a1e03d7f3aa2eaaea21)]:
  - deepagents@1.17.2

## 0.1.45

### Patch Changes

- [#557](https://github.com/langchain-ai/deepagentsjs/pull/557) [`e21fb23`](https://github.com/langchain-ai/deepagentsjs/commit/e21fb23ec369c87f79e2bb01ef116f791431d662) Thanks [@johannes117](https://github.com/johannes117)! - fix(acp): run the filesystem backend in virtual mode so tool searches stay within the workspace instead of scanning (and crashing on) the host filesystem
- Updated dependencies [[`e21fb23`](https://github.com/langchain-ai/deepagentsjs/commit/e21fb23ec369c87f79e2bb01ef116f791431d662), [`e261b7c`](https://github.com/langchain-ai/deepagentsjs/commit/e261b7c94625993947b591e37ed501c2d8f206ec), [`2dd1d79`](https://github.com/langchain-ai/deepagentsjs/commit/2dd1d79860c5d1dcd83cd22c8e5171dbc6d188af), [`a979eb9`](https://github.com/langchain-ai/deepagentsjs/commit/a979eb96c0066ccd18d43006f60e80e1c0911430), [`cc136b0`](https://github.com/langchain-ai/deepagentsjs/commit/cc136b0ef58f326066b018e18a2ed95e12b3f4a9), [`ea4e981`](https://github.com/langchain-ai/deepagentsjs/commit/ea4e981cedc5e79cbcad3fb45448e63b5c83afd6), [`d2f82ca`](https://github.com/langchain-ai/deepagentsjs/commit/d2f82ca52696198bf86819b6c3210fd9fd46e857)]:
  - deepagents@1.17.1

## 0.1.44

### Patch Changes

- [#1058](https://github.com/langchain-ai/deepagentsjs/pull/1058) [`06fa9a9`](https://github.com/langchain-ai/deepagentsjs/commit/06fa9a9a91dedb7ac67c2838a5d349cdbc448c59) Thanks [@byhow](https://github.com/byhow)! - `session/load` reads the thread's messages through the agent's state instead of the raw checkpoint, so it replays the agent's replies and tool calls now that deep agents store messages as deltas. The `@langchain/langgraph` peer floor rises to `^1.6.1`, as in `deepagents`.
- Updated dependencies [[`eed9717`](https://github.com/langchain-ai/deepagentsjs/commit/eed97173355dfb7a03ed7dc6cd062381c53a8584), [`06fa9a9`](https://github.com/langchain-ai/deepagentsjs/commit/06fa9a9a91dedb7ac67c2838a5d349cdbc448c59)]:
  - deepagents@1.17.0

## 0.1.43

### Patch Changes

- [#1064](https://github.com/langchain-ai/deepagentsjs/pull/1064) [`035f19b`](https://github.com/langchain-ai/deepagentsjs/commit/035f19b1b386add02ee3aaa8af429bb85baf8bfa) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(acp): ask for tool permission before the tool runs, and refuse when the request fails
  
  The permission prompt now runs inside the agent, in front of each of the agent's tool calls, so the tool does not start until the user allows it. A failed permission request, including one from a client that does not implement `session/request_permission`, now rejects the call instead of approving it, as does an option the server did not offer. `langchain` is now a peer dependency.

## 0.1.42

### Patch Changes

- Updated dependencies [[`a7cb900`](https://github.com/langchain-ai/deepagentsjs/commit/a7cb90020ca886a533279774b1b7d9ee110060bf), [`b9501d4`](https://github.com/langchain-ai/deepagentsjs/commit/b9501d4824e424d31e9786273e674a8f51243019), [`cca721d`](https://github.com/langchain-ai/deepagentsjs/commit/cca721d0289ca0f9eb1c483e2cbff1bc7dc07b81), [`2a9144b`](https://github.com/langchain-ai/deepagentsjs/commit/2a9144b4ceb801936e217037483020542bc1a937)]:
  - deepagents@1.16.5

## 0.1.41

### Patch Changes

- Updated dependencies [[`a0b7eb3`](https://github.com/langchain-ai/deepagentsjs/commit/a0b7eb3a08aba936065211e74c0fa428cd0bfb61), [`ea67c7e`](https://github.com/langchain-ai/deepagentsjs/commit/ea67c7ec9d3d4fa1fa074220339325cd9a82b1d1)]:
  - deepagents@1.16.4

## 0.1.40

### Patch Changes

- Updated dependencies [[`e520516`](https://github.com/langchain-ai/deepagentsjs/commit/e520516c1ddef008b6929dc635c9459736b3dabb), [`2160d18`](https://github.com/langchain-ai/deepagentsjs/commit/2160d187f5d5c330ed83e575ad0f406e98bdada3), [`ef35a77`](https://github.com/langchain-ai/deepagentsjs/commit/ef35a77099ec1a69b2592504c03f10a1b18e7474)]:
  - deepagents@1.16.3

## 0.1.39

### Patch Changes

- Updated dependencies [[`f4b4fd4`](https://github.com/langchain-ai/deepagentsjs/commit/f4b4fd4f2b0944b1b1f09b894d96f2453abdcd0b), [`0bf3e35`](https://github.com/langchain-ai/deepagentsjs/commit/0bf3e359c67bc6bcd695452e8ba582239925b6a7)]:
  - deepagents@1.16.2

## 0.1.38

### Patch Changes

- Updated dependencies [[`bf83c27`](https://github.com/langchain-ai/deepagentsjs/commit/bf83c27fd322a56082590c3426bbcea9014a5b6e), [`fcb8249`](https://github.com/langchain-ai/deepagentsjs/commit/fcb8249fa02debf96a7c293af939ce4276ffaded)]:
  - deepagents@1.16.1

## 0.1.37

### Patch Changes

- Updated dependencies [[`f002924`](https://github.com/langchain-ai/deepagentsjs/commit/f002924f7bac66d36568684430a5d64337c06dfa)]:
  - deepagents@1.16.0

## 0.1.36

### Patch Changes

- Updated dependencies [[`0e4d3ee`](https://github.com/langchain-ai/deepagentsjs/commit/0e4d3ee00d0ff8873f285833893db66738a66eee)]:
  - deepagents@1.15.1

## 0.1.35

### Patch Changes

- Updated dependencies [[`b448f22`](https://github.com/langchain-ai/deepagentsjs/commit/b448f220866bbb5d41924dfdbb1e0079c3b11838), [`5f42f2d`](https://github.com/langchain-ai/deepagentsjs/commit/5f42f2df3c814bebbac445c759a34f96c10bc036), [`389e8da`](https://github.com/langchain-ai/deepagentsjs/commit/389e8da2325cd726171a32f6f1ce9103c8789119), [`9333679`](https://github.com/langchain-ai/deepagentsjs/commit/9333679d3b5a5e4fb4d5e0104bf0630213c3ffff), [`9333679`](https://github.com/langchain-ai/deepagentsjs/commit/9333679d3b5a5e4fb4d5e0104bf0630213c3ffff)]:
  - deepagents@1.15.0

## 0.1.34

### Patch Changes

- Updated dependencies [[`9189214`](https://github.com/langchain-ai/deepagentsjs/commit/91892146d1c25647ccb338096cde7c04edccedcc), [`188c2b5`](https://github.com/langchain-ai/deepagentsjs/commit/188c2b5e4ef48b1c2fabba9a62a042b0d77f83ed)]:
  - deepagents@1.14.2

## 0.1.33

### Patch Changes

- Updated dependencies [[`3dfb256`](https://github.com/langchain-ai/deepagentsjs/commit/3dfb2568cbf91d06c999287755c12a0198236047), [`00dd5ec`](https://github.com/langchain-ai/deepagentsjs/commit/00dd5ec64f4a2c3571fc1b724cb6d052740b3dba)]:
  - deepagents@1.14.1

## 0.1.32

### Patch Changes

- Updated dependencies [[`6e6b036`](https://github.com/langchain-ai/deepagentsjs/commit/6e6b03631611da36bae0a2ff62f8ba682a423a81)]:
  - deepagents@1.14.0

## 0.1.31

### Patch Changes

- Updated dependencies [[`7f8d150`](https://github.com/langchain-ai/deepagentsjs/commit/7f8d150730a8c27b0dc852764406c9272967a440), [`9be2581`](https://github.com/langchain-ai/deepagentsjs/commit/9be2581ddae51f57ca6153e100d8b87ccf2c7c50)]:
  - deepagents@1.13.5

## 0.1.30

### Patch Changes

- Updated dependencies [[`eb859e8`](https://github.com/langchain-ai/deepagentsjs/commit/eb859e8b8e2ae533826c6857a2b0745fdd5e357b)]:
  - deepagents@1.13.4

## 0.1.30-rc.0

### Patch Changes

- Updated dependencies [[`22cc873`](https://github.com/langchain-ai/deepagentsjs/commit/22cc873c3d7f85cb523c3390c65f4d041557992c)]:
  - deepagents@1.13.4-rc.0

## 0.1.29

### Patch Changes

- Updated dependencies [[`b393223`](https://github.com/langchain-ai/deepagentsjs/commit/b393223f6f6f37716979ee23ed561338f7ea63fc), [`2cce30d`](https://github.com/langchain-ai/deepagentsjs/commit/2cce30d269f25d3b8836bdce73ea84c08f8e4fbb), [`5f69f35`](https://github.com/langchain-ai/deepagentsjs/commit/5f69f3510b4ecc7e9ad989c009e5ea16886ff812)]:
  - deepagents@1.13.3

## 0.1.28

### Patch Changes

- [#786](https://github.com/langchain-ai/deepagentsjs/pull/786) [`3ab66a7`](https://github.com/langchain-ai/deepagentsjs/commit/3ab66a7470248004da795f85c3eda2c0f6e20b23) Thanks [@hntrl](https://github.com/hntrl)! - fix(filesystem): preserve pagination metadata for ACP-backed reads

  Return source ranges, total line counts, and continuation offsets when reading paginated editor buffers through ACP.

- Updated dependencies [[`3ab66a7`](https://github.com/langchain-ai/deepagentsjs/commit/3ab66a7470248004da795f85c3eda2c0f6e20b23), [`a78d727`](https://github.com/langchain-ai/deepagentsjs/commit/a78d72745a5b35cdebdad4986d28e7979057948e)]:
  - deepagents@1.13.2

## 0.1.27

### Patch Changes

- Updated dependencies [[`bcc2f5d`](https://github.com/langchain-ai/deepagentsjs/commit/bcc2f5d0a8ac22898b716fc00b425fee208c8b86), [`95afe3e`](https://github.com/langchain-ai/deepagentsjs/commit/95afe3e2682622067a263d2d24129985535b0f3b)]:
  - deepagents@1.13.1

## 0.1.26

### Patch Changes

- [#769](https://github.com/langchain-ai/deepagentsjs/pull/769) [`d4045de`](https://github.com/langchain-ai/deepagentsjs/commit/d4045de67715bf3cd6198b0d516d176c0e4b75d0) Thanks [@hntrl](https://github.com/hntrl)! - chore(deps): update langgraph deps to track serialization fix

- Updated dependencies [[`85a55e1`](https://github.com/langchain-ai/deepagentsjs/commit/85a55e14da6cb19877ddd81d898d78d6ededfe74), [`f124127`](https://github.com/langchain-ai/deepagentsjs/commit/f124127255fbd4e4b03eb84a4b39c70421a07e35), [`d4045de`](https://github.com/langchain-ai/deepagentsjs/commit/d4045de67715bf3cd6198b0d516d176c0e4b75d0), [`ba8d4aa`](https://github.com/langchain-ai/deepagentsjs/commit/ba8d4aa71664c23027e57eee0fcaa2701d60408f), [`b20d6ad`](https://github.com/langchain-ai/deepagentsjs/commit/b20d6adc3dc7caf01281832548a17f381561318c)]:
  - deepagents@1.13.0

## 0.1.25

### Patch Changes

- Updated dependencies [[`b2afb8d`](https://github.com/langchain-ai/deepagentsjs/commit/b2afb8d600570b633fd97d4d2f8fd8bdb229ce35), [`68337fc`](https://github.com/langchain-ai/deepagentsjs/commit/68337fcca19a6d7cc18e8917d575ea9ca3aebcbe), [`7550c65`](https://github.com/langchain-ai/deepagentsjs/commit/7550c65204bdd9141a88b9b42d46899e05c7bc43)]:
  - deepagents@1.12.4

## 0.1.24

### Patch Changes

- Updated dependencies [[`77e104f`](https://github.com/langchain-ai/deepagentsjs/commit/77e104f26a62ae34afbb1393edf191009d37280c), [`239be7e`](https://github.com/langchain-ai/deepagentsjs/commit/239be7e883227e463504652bc00272ec947a21a6), [`1439bbf`](https://github.com/langchain-ai/deepagentsjs/commit/1439bbfb267e92b7a19ce0924399591495976c21)]:
  - deepagents@1.12.3

## 0.1.23

### Patch Changes

- Updated dependencies [[`590c2a5`](https://github.com/langchain-ai/deepagentsjs/commit/590c2a5042473f096d5fac5ddbb4be96e2ace0f2)]:
  - deepagents@1.12.2

## 0.1.22

### Patch Changes

- Updated dependencies [[`ffec5de`](https://github.com/langchain-ai/deepagentsjs/commit/ffec5de0e66ed5ab64bc4c6bee2ff90effb4bfa1)]:
  - deepagents@1.12.1

## 0.1.21

### Patch Changes

- Updated dependencies [[`d25097f`](https://github.com/langchain-ai/deepagentsjs/commit/d25097f78d0e66741da34e1d74551f3c19991126), [`1225a7f`](https://github.com/langchain-ai/deepagentsjs/commit/1225a7ff8673686c2a3c0411636a9511b7d8d0d0), [`dd142fe`](https://github.com/langchain-ai/deepagentsjs/commit/dd142fe4fc54c986d5bcf51211d9a839a427e931)]:
  - deepagents@1.12.0

## 0.1.21-rc.1

### Patch Changes

- Updated dependencies [[`1225a7f`](https://github.com/langchain-ai/deepagentsjs/commit/1225a7ff8673686c2a3c0411636a9511b7d8d0d0)]:
  - deepagents@1.12.0-rc.1

## 0.1.21-rc.0

### Patch Changes

- Updated dependencies [[`d25097f`](https://github.com/langchain-ai/deepagentsjs/commit/d25097f78d0e66741da34e1d74551f3c19991126), [`dd142fe`](https://github.com/langchain-ai/deepagentsjs/commit/dd142fe4fc54c986d5bcf51211d9a839a427e931)]:
  - deepagents@1.12.0-rc.0

## 0.1.20

### Patch Changes

- Updated dependencies [[`2ebb178`](https://github.com/langchain-ai/deepagentsjs/commit/2ebb1785e4625ecf82635582e17fe41fbfbac603)]:
  - deepagents@1.11.1

## 0.1.19

### Patch Changes

- Updated dependencies [[`39a7049`](https://github.com/langchain-ai/deepagentsjs/commit/39a7049e4dbf99a31223c4e31cf79a2ed5115634), [`6ae9d1e`](https://github.com/langchain-ai/deepagentsjs/commit/6ae9d1eab92131ea9cfd7bef024cf1ab343641ea), [`cc26c41`](https://github.com/langchain-ai/deepagentsjs/commit/cc26c41df2851acacc86a743878b5c847a8f5d59), [`4643148`](https://github.com/langchain-ai/deepagentsjs/commit/4643148e8b64c796d3144210bac3ad1c6f5b2091), [`eb18c70`](https://github.com/langchain-ai/deepagentsjs/commit/eb18c70d8d0871bc72aeb8be6581a98506829c6f)]:
  - deepagents@1.11.0

## 0.1.18

### Patch Changes

- Updated dependencies [[`7c8a770`](https://github.com/langchain-ai/deepagentsjs/commit/7c8a770fac90fd50dfe08af67a0ce073a33e4ef7)]:
  - deepagents@1.10.8

## 0.1.17

### Patch Changes

- Updated dependencies [[`8efde93`](https://github.com/langchain-ai/deepagentsjs/commit/8efde93792dfc324e70b441eacbb810532f347c4)]:
  - deepagents@1.10.7

## 0.1.16

### Patch Changes

- Updated dependencies [[`d7ecab2`](https://github.com/langchain-ai/deepagentsjs/commit/d7ecab2d9f9d41321a043eed6edc3366a1381a67), [`1a2b2df`](https://github.com/langchain-ai/deepagentsjs/commit/1a2b2df5528f0f61870b054fff8291355f6a2a0b), [`42f34b6`](https://github.com/langchain-ai/deepagentsjs/commit/42f34b65ededf4a1fbf3cd4bbff486ddfeb320e9), [`0ae10d7`](https://github.com/langchain-ai/deepagentsjs/commit/0ae10d7e26c84203a5273939c9ad7a9c8c8661c6)]:
  - deepagents@1.10.6

## 0.1.15

### Patch Changes

- Updated dependencies [[`7c4a11e`](https://github.com/langchain-ai/deepagentsjs/commit/7c4a11eacc11c3720b70d802068300ac3b4d8651)]:
  - deepagents@1.10.5

## 0.1.14

### Patch Changes

- Updated dependencies [[`18557db`](https://github.com/langchain-ai/deepagentsjs/commit/18557db7bbdf92052ed5f994512fb70e11989e69), [`773cac5`](https://github.com/langchain-ai/deepagentsjs/commit/773cac5dc7efc7843dd882642d91f7d64d6fde81), [`1ca6dc9`](https://github.com/langchain-ai/deepagentsjs/commit/1ca6dc92fd40a6d845d24b95ba14b8f2643db394), [`03df237`](https://github.com/langchain-ai/deepagentsjs/commit/03df237385fbdfefd862076c5588eb39cb6e43c3), [`84f3c0c`](https://github.com/langchain-ai/deepagentsjs/commit/84f3c0c2f1cad271191bcc138b84ba5b9c9205c9), [`72cfb0c`](https://github.com/langchain-ai/deepagentsjs/commit/72cfb0c0384b30059b5e8028139a2e167c1be882), [`04cc3fc`](https://github.com/langchain-ai/deepagentsjs/commit/04cc3fc26001ee566ed94de44c2dda2cf6adecc4), [`18fbb48`](https://github.com/langchain-ai/deepagentsjs/commit/18fbb4839050e98ae3cfd36ec69b11f0725ad6d6), [`e3d4b53`](https://github.com/langchain-ai/deepagentsjs/commit/e3d4b5367b1825df56c919b483ec4a3e117d631f)]:
  - deepagents@1.10.4

## 0.1.13

### Patch Changes

- Updated dependencies [[`bfb6eec`](https://github.com/langchain-ai/deepagentsjs/commit/bfb6eecdfe617645b3bdebf9a60d4b08e575cef7), [`9c666ba`](https://github.com/langchain-ai/deepagentsjs/commit/9c666ba44adc1f8b428546c2191ea71d88b03998), [`9221c8a`](https://github.com/langchain-ai/deepagentsjs/commit/9221c8a2b5236954f674e30f3ef0e2962f54fb56), [`f6d3f13`](https://github.com/langchain-ai/deepagentsjs/commit/f6d3f13559bd2d9dfad63e379b59ad7577e828be)]:
  - deepagents@1.10.3

## 0.1.12

### Patch Changes

- Updated dependencies [[`f088089`](https://github.com/langchain-ai/deepagentsjs/commit/f0880899ea6726b7320b0888d0f6a10a7749e1bf), [`7c33a86`](https://github.com/langchain-ai/deepagentsjs/commit/7c33a8695f2e16217779bef5c6fca28230f18815)]:
  - deepagents@1.10.2

## 0.1.11

### Patch Changes

- Updated dependencies [[`f164f99`](https://github.com/langchain-ai/deepagentsjs/commit/f164f992e06a157573612fb2640232f44d9daa18)]:
  - deepagents@1.10.1

## 0.1.10

### Patch Changes

- Updated dependencies [[`b1e1b7b`](https://github.com/langchain-ai/deepagentsjs/commit/b1e1b7bd3bcc3bd5b03dd461e72559ed69c77e22)]:
  - deepagents@1.10.0

## 0.1.9

### Patch Changes

- [#501](https://github.com/langchain-ai/deepagentsjs/pull/501) [`5b0eaea`](https://github.com/langchain-ai/deepagentsjs/commit/5b0eaea7b20461414983b71ba08d26d078b49214) Thanks [@sukhmanghotraa](https://github.com/sukhmanghotraa)! - fix: bump @langchain/core to ^1.1.42 across all workspace packages

- Updated dependencies [[`5b0eaea`](https://github.com/langchain-ai/deepagentsjs/commit/5b0eaea7b20461414983b71ba08d26d078b49214), [`e90171a`](https://github.com/langchain-ai/deepagentsjs/commit/e90171abe4bcc76767246be470a7b17b94692f41), [`8fd575f`](https://github.com/langchain-ai/deepagentsjs/commit/8fd575f06ca27cb0bef1a649aa34124a2c04ddd3), [`3657941`](https://github.com/langchain-ai/deepagentsjs/commit/3657941ea36b21b9b512c1eb68a250ae79124383), [`998d772`](https://github.com/langchain-ai/deepagentsjs/commit/998d772a07acc76fcc0d419e65b3c74a64d9ac52), [`55f3bd8`](https://github.com/langchain-ai/deepagentsjs/commit/55f3bd8d74cac22d124fd6d1b11538dc2c2c2aec), [`79e20e1`](https://github.com/langchain-ai/deepagentsjs/commit/79e20e18082a19b65094b953cd857908a7525801), [`2442d7d`](https://github.com/langchain-ai/deepagentsjs/commit/2442d7d080c8a1008197eda526de52400303dd72), [`43cd121`](https://github.com/langchain-ai/deepagentsjs/commit/43cd121133562abf0dee76c6db01f2bde0eb3fd3), [`2994444`](https://github.com/langchain-ai/deepagentsjs/commit/2994444f32a6c0503defa6157652e742361abb00)]:
  - deepagents@1.9.1

## 0.1.8

### Patch Changes

- [#434](https://github.com/langchain-ai/deepagentsjs/pull/434) [`89ee206`](https://github.com/langchain-ai/deepagentsjs/commit/89ee206ba6dd07f895c662755a2058b08fcb5315) Thanks [@hntrl](https://github.com/hntrl)! - bump langgraph + langchain versions

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): support multimodal files for backends

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - chore(deepagents): refactor backend method names - lsInfo -> ls, grepRaw -> grep, globInfo -> glob

- Updated dependencies [[`89ee206`](https://github.com/langchain-ai/deepagentsjs/commit/89ee206ba6dd07f895c662755a2058b08fcb5315), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`815bc0f`](https://github.com/langchain-ai/deepagentsjs/commit/815bc0fac4b4d0d9b3e7fb97dd64ed8e2bbfb317), [`dc030a5`](https://github.com/langchain-ai/deepagentsjs/commit/dc030a5238534b8f63bc9d28b1608ded45e2fffc), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518)]:
  - deepagents@1.9.0

## 0.1.8-alpha.0

### Patch Changes

- Updated dependencies [[`815bc0f`](https://github.com/langchain-ai/deepagentsjs/commit/815bc0fac4b4d0d9b3e7fb97dd64ed8e2bbfb317), [`dc030a5`](https://github.com/langchain-ai/deepagentsjs/commit/dc030a5238534b8f63bc9d28b1608ded45e2fffc), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518), [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518)]:
  - deepagents@1.8.9-alpha.0

## 0.1.7

### Patch Changes

- [#395](https://github.com/langchain-ai/deepagentsjs/pull/395) [`92b2657`](https://github.com/langchain-ai/deepagentsjs/commit/92b26577b81979636222eb77e938650e2e4d752c) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): bump langchain deps

- Updated dependencies [[`92b2657`](https://github.com/langchain-ai/deepagentsjs/commit/92b26577b81979636222eb77e938650e2e4d752c)]:
  - deepagents@1.8.8

## 0.1.6

### Patch Changes

- [#390](https://github.com/langchain-ai/deepagentsjs/pull/390) [`9301a9e`](https://github.com/langchain-ai/deepagentsjs/commit/9301a9efcc86abb7a5225d153770e293ebaa54e8) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): update langchain packages

- Updated dependencies [[`2de4302`](https://github.com/langchain-ai/deepagentsjs/commit/2de43020032722d5951a22b2411aa38ea6e5bd1c), [`9301a9e`](https://github.com/langchain-ai/deepagentsjs/commit/9301a9efcc86abb7a5225d153770e293ebaa54e8)]:
  - deepagents@1.8.7

## 0.1.5

### Patch Changes

- Updated dependencies [[`028f2f8`](https://github.com/langchain-ai/deepagentsjs/commit/028f2f818f9c4f95e71308fbdc80d035f0709224), [`8e6a283`](https://github.com/langchain-ai/deepagentsjs/commit/8e6a28316b8a1cf620192312917a9fd43aa8693c)]:
  - deepagents@1.8.6

## 0.1.4

### Patch Changes

- Updated dependencies [[`140e9ef`](https://github.com/langchain-ai/deepagentsjs/commit/140e9ef5176776261ddc0775d1858eb1374a20cb), [`3254f71`](https://github.com/langchain-ai/deepagentsjs/commit/3254f71708de076fb1e17f5065b45318394d0c9e), [`2b76272`](https://github.com/langchain-ai/deepagentsjs/commit/2b76272e9c435b5e23bede7cd79ab4ba8efae2c8), [`759fe19`](https://github.com/langchain-ai/deepagentsjs/commit/759fe19a776eb0befb55d83b1030824c28704a32), [`3ff382e`](https://github.com/langchain-ai/deepagentsjs/commit/3ff382e2ba0aa3ffa1f7431eec5bdf908075fa74), [`cb352a0`](https://github.com/langchain-ai/deepagentsjs/commit/cb352a0412f2cf66109f7fbe63c65b7d14b0df88)]:
  - deepagents@1.8.5

## 0.1.3

### Patch Changes

- Updated dependencies [[`ab4a515`](https://github.com/langchain-ai/deepagentsjs/commit/ab4a515f37cc166cb5015afa3617f625b343bcbb), [`5a4df6c`](https://github.com/langchain-ai/deepagentsjs/commit/5a4df6c050284e6024229ece108d58bcff3fdc66), [`01da088`](https://github.com/langchain-ai/deepagentsjs/commit/01da08863acd74da303b78950050f3df850216fe)]:
  - deepagents@1.8.4

## 0.1.2

### Patch Changes

- Updated dependencies [[`7ffb0b6`](https://github.com/langchain-ai/deepagentsjs/commit/7ffb0b637524ec5469adde419f2ef309d2d78356)]:
  - deepagents@1.8.3

## 0.1.1

### Patch Changes

- [#291](https://github.com/langchain-ai/deepagentsjs/pull/291) [`2195638`](https://github.com/langchain-ai/deepagentsjs/commit/2195638ae813d40ce3f5ef5b2d5c3c775529c800) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(acp): add authMethods to InitializeResponse for ACP registry compliance

- Updated dependencies [[`454fa26`](https://github.com/langchain-ai/deepagentsjs/commit/454fa268041a5ad08af2eff991102079e5d5d50b), [`5f499ed`](https://github.com/langchain-ai/deepagentsjs/commit/5f499ed5af8aeab21dfe7a596a7339eef374d92a), [`1b8bde9`](https://github.com/langchain-ai/deepagentsjs/commit/1b8bde902f071803781761c48a7d3f3c0fec5578), [`5af9514`](https://github.com/langchain-ai/deepagentsjs/commit/5af9514ac4f51a909f202eacaabbc13972978791)]:
  - deepagents@1.8.2

## 0.1.0

### Minor Changes

- [#191](https://github.com/langchain-ai/deepagentsjs/pull/191) [`db3ad2c`](https://github.com/langchain-ai/deepagentsjs/commit/db3ad2c50678e396ce440921bc4186eeb1138b54) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(acp): add ACP support
